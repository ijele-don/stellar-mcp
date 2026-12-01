#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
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
import { formatErrorResponse, ValidationError } from './errors.js';
import logger from './logger.js';
import { getPrompt, PROMPTS } from './prompts.js';
import { TOOL_MAP, TOOL_REGISTRY } from './registry.js';
import {
  LIST_RESOURCES,
  LIST_RESOURCE_TEMPLATES,
  readResource,
} from './resources.js';
import { truncateForContext } from './utils/json.js';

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
  return readResource(request.params.uri);
});

server.setRequestHandler(ListPromptsRequestSchema, async () => ({
  prompts: PROMPTS,
}));

server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  return getPrompt(request.params.name, request.params.arguments);
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info(
    {
      network: config.stellarNetwork,
      allowMainnetWrites: config.allowMainnetWrites,
      tools: TOOL_REGISTRY.length,
    },
    'stellar-mcp server started over stdio'
  );
}

main().catch((err) => {
  logger.fatal({ err }, 'Fatal error starting stellar-mcp');
  process.exit(1);
});
