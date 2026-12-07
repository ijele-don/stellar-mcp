import dotenv from 'dotenv';
import { z } from 'zod';

// Load .env silently so stdout is never polluted for MCP stdio transport.
dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);

export const NetworkNameSchema = z.enum([
  'mainnet',
  'testnet',
  'futurenet',
  'local',
  'custom',
]);

export type NetworkName = z.infer<typeof NetworkNameSchema>;

export const configSchema = z.object({
  stellarNetwork: NetworkNameSchema.default('testnet'),
  horizonUrl: z.string().url().optional(),
  sorobanRpcUrl: z.string().url().optional(),
  mainnetHorizonUrl: z.string().url().optional(),
  mainnetSorobanRpcUrl: z.string().url().optional(),
  networkPassphrase: z.string().min(1).optional(),
  stellarSecretKey: z.string().startsWith('S').length(56).optional(),
  allowMainnetWrites: z.boolean().default(false),
  logLevel: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  mcpTransport: z.enum(['stdio', 'http']).default('stdio'),
  mcpHttpHost: z.string().min(1).default('127.0.0.1'),
  mcpHttpPort: z.coerce.number().int().min(1).max(65535).default(3000),
  mcpHttpAuthToken: z.string().min(1).optional(),
  mcpHttpAllowedOrigins: z.array(z.string().min(1)).default([]),
});

export type Config = z.infer<typeof configSchema>;

export function parseConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const allowedOrigins = env.MCP_HTTP_ALLOWED_ORIGINS
    ? env.MCP_HTTP_ALLOWED_ORIGINS.split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const raw = {
    stellarNetwork: env.STELLAR_NETWORK || 'testnet',
    horizonUrl: env.HORIZON_URL || undefined,
    sorobanRpcUrl: env.SOROBAN_RPC_URL || undefined,
    mainnetHorizonUrl: env.MAINNET_HORIZON_URL || undefined,
    mainnetSorobanRpcUrl: env.MAINNET_SOROBAN_RPC_URL || undefined,
    networkPassphrase: env.NETWORK_PASSPHRASE || undefined,
    stellarSecretKey: env.STELLAR_SECRET_KEY || undefined,
    allowMainnetWrites: env.ALLOW_MAINNET_WRITES === 'true',
    logLevel: env.LOG_LEVEL || 'info',
    mcpTransport: env.MCP_TRANSPORT || 'stdio',
    mcpHttpHost: env.MCP_HTTP_HOST || '127.0.0.1',
    mcpHttpPort: env.MCP_HTTP_PORT || '3000',
    mcpHttpAuthToken: env.MCP_HTTP_AUTH_TOKEN || undefined,
    mcpHttpAllowedOrigins: allowedOrigins,
  };

  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    // Write validation errors to stderr, never stdout.
    process.stderr.write(
      `Invalid stellar-mcp configuration: ${JSON.stringify(parsed.error.format())}\n`
    );
    throw new Error('Invalid stellar-mcp configuration');
  }

  return parsed.data;
}

export const config: Config = parseConfig();
