import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseConfig } from '../src/config.js';
import {
  isBearerAuthorized,
  isEntrypointModule,
  isOriginAllowed,
} from '../src/index.js';

describe('server entrypoint and HTTP security helpers', () => {
  it('isEntrypointModule resolves symlinks to match the target module', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellar-mcp-test-'));
    try {
      const target = path.join(tmpDir, 'index.js');
      const link = path.join(tmpDir, 'stellar-mcp-bin');
      fs.writeFileSync(target, '');
      fs.symlinkSync(target, link);

      const moduleUrl = pathToFileURL(target).href;
      expect(isEntrypointModule(target, moduleUrl)).toBe(true);
      expect(isEntrypointModule(link, moduleUrl)).toBe(true);
      expect(isEntrypointModule(undefined, moduleUrl)).toBe(false);
      expect(isEntrypointModule(path.join(tmpDir, 'other.js'), moduleUrl)).toBe(
        false
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('isOriginAllowed permits missing origins, loopback origins, and configured origins', () => {
    expect(isOriginAllowed(undefined, [])).toBe(true);
    expect(isOriginAllowed('http://localhost:5173', [])).toBe(true);
    expect(isOriginAllowed('http://127.0.0.1:8080', [])).toBe(true);
    expect(isOriginAllowed('https://evil.example', [])).toBe(false);
    expect(isOriginAllowed('not-a-url', [])).toBe(false);
    expect(
      isOriginAllowed('https://app.example.com', ['https://app.example.com'])
    ).toBe(true);
  });

  it('isBearerAuthorized enforces constant-time bearer token matching when configured', () => {
    expect(isBearerAuthorized(undefined, undefined)).toBe(true);
    expect(isBearerAuthorized(undefined, 'secret-token')).toBe(false);
    expect(isBearerAuthorized('Basic abc', 'secret-token')).toBe(false);
    expect(isBearerAuthorized('Bearer wrong', 'secret-token')).toBe(false);
    expect(isBearerAuthorized('Bearer secret-token', 'secret-token')).toBe(true);
  });

  it('parseConfig parses MCP_HTTP_AUTH_TOKEN and MCP_HTTP_ALLOWED_ORIGINS', () => {
    const cfg = parseConfig({
      MCP_HTTP_AUTH_TOKEN: 'my-secret',
      MCP_HTTP_ALLOWED_ORIGINS: ' https://a.example , https://b.example ',
    });
    expect(cfg.mcpHttpAuthToken).toBe('my-secret');
    expect(cfg.mcpHttpAllowedOrigins).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });
});
