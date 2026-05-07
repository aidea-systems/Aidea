/**
 * Deterministic JSON serialization for hashing arbitrary payloads.
 *
 * Object keys are sorted recursively before emission so two objects that
 * differ only in key insertion order produce identical strings. Arrays
 * preserve order — array order is part of the value, not noise. Primitive
 * encoding follows `JSON.stringify` (escape sequences, unicode escapes).
 *
 * Throws on values that `JSON.stringify` would silently drop or reject:
 *   - `undefined` (top-level or as an object value)
 *   - functions
 *   - `Symbol`
 *   - `BigInt`
 *
 * Silent omission would change the hash without changing the input shape
 * callers see, defeating the purpose of canonical hashing — fail loudly
 * instead. The first concrete consumer is SourceRecord's
 * `payload_hash` (SHA-256 hex over canonical JSON of `raw_payload`),
 * which uses the hash for duplicate detection and cross-tenant
 * dedup-style queries.
 */
export function canonicalJsonStringify(value: unknown): string {
  return encode(value);
}

function encode(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        `canonicalJsonStringify: non-finite numbers are not JSON-serializable (got ${String(value)})`,
      );
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return `[${value.map((v) => encode(v)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>).sort();
    const parts = entries.map((k) => {
      const v = (value as Record<string, unknown>)[k];
      return `${JSON.stringify(k)}:${encode(v)}`;
    });
    return `{${parts.join(',')}}`;
  }
  if (typeof value === 'undefined') {
    throw new Error('canonicalJsonStringify: undefined is not JSON-serializable');
  }
  if (typeof value === 'function') {
    throw new Error('canonicalJsonStringify: function values are not JSON-serializable');
  }
  if (typeof value === 'symbol') {
    throw new Error('canonicalJsonStringify: Symbol values are not JSON-serializable');
  }
  if (typeof value === 'bigint') {
    throw new Error('canonicalJsonStringify: BigInt values are not JSON-serializable');
  }
  throw new Error(`canonicalJsonStringify: unsupported value type ${typeof value}`);
}
