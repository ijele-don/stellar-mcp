/**
 * Recursively converts values (including BigInt, Uint8Array/Buffer, Map, Set)
 * into JSON-safe structures while guarding against circular references.
 */
export function toJsonSafe(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return Buffer.from(value).toString('hex');
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value !== 'object') {
    return String(value);
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => toJsonSafe(item, seen));
  }

  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value.entries()) {
      out[String(k)] = toJsonSafe(v, seen);
    }
    return out;
  }

  if (value instanceof Set) {
    return Array.from(value).map((item) => toJsonSafe(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined && typeof v !== 'function') {
      out[k] = toJsonSafe(v, seen);
    }
  }
  return out;
}

/**
 * Serializes an object to pretty JSON and truncates cleanly if it exceeds
 * maxChars so MCP responses do not overflow LLM context windows.
 */
export function truncateForContext(obj: unknown, maxChars = 32_000): string {
  const serialized = JSON.stringify(toJsonSafe(obj), null, 2);
  if (serialized.length <= maxChars) {
    return serialized;
  }

  const notice = `\n\n... [Truncated: output exceeded ${maxChars} characters (total ${serialized.length} chars)]`;
  const sliceLen = Math.max(0, maxChars - notice.length);
  return serialized.slice(0, sliceLen) + notice;
}
