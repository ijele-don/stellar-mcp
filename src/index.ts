#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { ZodError } from 'zod';

import { config } from './config.js';
import {
  formatErrorResponse,
  NotFoundError,
  ValidationError,
} from './errors.js';
import logger from './logger.js';
import { getPrompt, PROMPTS } from './prompts.js';
import { TOOL_MAP, TOOL_REGISTRY } from './registry.js';
import {
  LIST_RESOURCES,
  LIST_RESOURCE_TEMPLATES,
  readResource,
} from './resources.js';
import { truncateForContext } from './utils/json.js';

function toMcpProtocolError(err: unknown): McpError {
  if (err instanceof McpError) {
    return err;
  }
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    return new McpError(ErrorCode.InvalidParams, `Invalid arguments: ${details}`);
  }
  if (err instanceof NotFoundError || err instanceof ValidationError) {
    return new McpError(ErrorCode.InvalidParams, err.message);
  }
  const message = err instanceof Error ? err.message : String(err);
  return new McpError(ErrorCode.InternalError, message);
}

export function createMcpServer(): Server {
  const server = new Server(
    {
      name: 'stellar-mcp',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_REGISTRY.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const tool = TOOL_MAP.get(name);

    if (!tool) {
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }

    try {
      const parsedArgs = tool.zodSchema.parse(args ?? {});
      const result = await tool.handler(parsedArgs);

      return {
        content: [
          {
            type: 'text',
            text: truncateForContext(result),
          },
        ],
      };
    } catch (err) {
      const normalized =
        err instanceof ZodError
          ? new ValidationError('Invalid tool arguments', {
              issues: err.issues.map((i) => ({
                path: i.path.join('.'),
                message: i.message,
              })),
            })
          : err;

      logger.warn({ tool: name, err: normalized }, 'Tool execution failed');

      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: truncateForContext(formatErrorResponse(normalized)),
          },
        ],
      };
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: LIST_RESOURCES,
  }));

  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: LIST_RESOURCE_TEMPLATES,
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    try {
      return await readResource(request.params.uri);
    } catch (err) {
      throw toMcpProtocolError(err);
    }
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: PROMPTS,
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    try {
      return getPrompt(request.params.name, request.params.arguments);
    } catch (err) {
      throw toMcpProtocolError(err);
    }
  });

  return server;
}

async function startStdio(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  logger.info(
    {
      transport: 'stdio',
      network: config.stellarNetwork,
      allowMainnetWrites: config.allowMainnetWrites,
      tools: TOOL_REGISTRY.length,
    },
    'stellar-mcp server started over stdio'
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down stellar-mcp stdio server');
    await server.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

export function isEntrypointModule(
  argv1: string | undefined,
  moduleUrl: string
): boolean {
  if (!argv1) {
    return false;
  }
  const resolveReal = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return resolveReal(argv1) === resolveReal(fileURLToPath(moduleUrl));
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[]
): boolean {
  if (origin === undefined) {
    return true;
  }
  if (allowedOrigins.includes(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    return LOOPBACK_HOSTNAMES.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function isBearerAuthorized(
  authHeader: string | undefined,
  expectedToken: string | undefined
): boolean {
  if (!expectedToken) {
    return true;
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = Buffer.from(authHeader.slice('Bearer '.length).trim(), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(provided, expected);
}

async function startHttp(): Promise<void> {
  if (
    !LOOPBACK_HOSTNAMES.has(config.mcpHttpHost) &&
    !config.mcpHttpAuthToken
  ) {
    logger.warn(
      { host: config.mcpHttpHost },
      'HTTP transport is bound to a non-loopback interface without MCP_HTTP_AUTH_TOKEN configured'
    );
  }

  const httpServer = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', server: 'stellar-mcp', version: '0.1.0' }));
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    if (!isOriginAllowed(req.headers.origin, config.mcpHttpAllowedOrigins)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: disallowed Origin' }));
      return;
    }

    if (!isBearerAuthorized(req.headers.authorization, config.mcpHttpAuthToken)) {
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'Bearer',
      });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const server = createMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      logger.error({ err }, 'HTTP MCP request error');
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal Server Error' }));
      }
    }
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(config.mcpHttpPort, config.mcpHttpHost, resolve);
  });

  logger.info(
    {
      transport: 'http',
      host: config.mcpHttpHost,
      port: config.mcpHttpPort,
      network: config.stellarNetwork,
      allowMainnetWrites: config.allowMainnetWrites,
      tools: TOOL_REGISTRY.length,
    },
    `stellar-mcp server listening on http://${config.mcpHttpHost}:${config.mcpHttpPort}/mcp`
  );

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down stellar-mcp HTTP server');
    httpServer.close(() => process.exit(0));
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

async function main(): Promise<void> {
  if (config.mcpTransport === 'http') {
    await startHttp();
  } else {
    await startStdio();
  }
}

if (isEntrypointModule(process.argv[1], import.meta.url)) {
  main().catch((err) => {
    logger.fatal({ err }, 'Fatal error starting stellar-mcp');
    process.exit(1);
  });
}
