import { describe, expect, it } from 'vitest';

import { PROMPTS } from '../src/prompts.js';
import { TOOL_MAP, TOOL_REGISTRY } from '../src/registry.js';
import { LIST_RESOURCES, LIST_RESOURCE_TEMPLATES } from '../src/resources.js';

describe('MCP registry, resources, and prompts', () => {
  it('registers all 14 unique tools with valid schemas', () => {
    expect(TOOL_REGISTRY).toHaveLength(14);
    expect(TOOL_MAP.size).toBe(14);
    expect(TOOL_MAP.has('compare_contract_wasm')).toBe(true);

    for (const tool of TOOL_REGISTRY) {
      expect(tool.name).toMatch(/^[a-z0-9_]+$/);
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema.type).toBe('object');
      expect(typeof tool.handler).toBe('function');
      expect(tool.zodSchema).toBeDefined();
    }
  });

  it('defines expected MCP resources and templates', () => {
    expect(LIST_RESOURCES.map((r) => r.uri)).toContain('stellar://network/status');
    expect(LIST_RESOURCE_TEMPLATES.map((t) => t.uriTemplate)).toEqual([
      'soroban://contract/{contract_id}/spec',
      'stellar://account/{account_id}',
    ]);
  });

  it('defines expected MCP prompts', () => {
    expect(PROMPTS.map((p) => p.name)).toEqual([
      'debug-failed-tx',
      'audit-contract-storage',
      'review-xdr-safety',
    ]);
  });
});
