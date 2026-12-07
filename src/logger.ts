import pino from 'pino';

import { config } from './config.js';

const redactPaths = [
  'STELLAR_SECRET_KEY',
  'secret',
  'secretKey',
  'privateKey',
  'MCP_HTTP_AUTH_TOKEN',
  'authorization',
];

/**
 * Logger configured to write strictly to stderr (fd 2) so MCP stdout JSON-RPC
 * frames are never corrupted.
 */
export const logger = pino(
  {
    level: config.logLevel,
    redact: redactPaths,
    base: null,
    formatters: {
      level(label) {
        return { level: label };
      },
    },
  },
  pino.destination(2)
);

export default logger;
