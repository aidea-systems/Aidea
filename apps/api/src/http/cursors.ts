import { type Result, err, ok } from '@bi/core';

/**
 * Opaque base64url-encoded JSON cursors per ADR 0014. Clients receive
 * `nextCursor` from a list response and pass it back as `?cursor=...`;
 * they never construct cursors themselves.
 *
 * Encoding is generic; decoding is per-endpoint (each cursor shape has
 * its own validator), so cursors from one endpoint don't accidentally
 * decode to a different endpoint's shape.
 */

export type InvalidCursorError = { kind: 'InvalidCursor'; input: string; reason: string };

export function encodeCursor(cursor: object): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/**
 * Decode an opaque cursor, validating the shape via the supplied
 * validator. Both base64-decode and JSON-parse failures, plus shape
 * validation failures, surface as `InvalidCursorError`.
 *
 * The validator throws (returning an Error) on shape mismatch; the
 * decoder catches it and translates into the Result error so the route
 * handler can map to a 400.
 */
export function decodeCursor<T>(
  raw: string,
  validate: (parsed: unknown) => T,
): Result<T, InvalidCursorError> {
  let json: string;
  try {
    json = Buffer.from(raw, 'base64url').toString('utf8');
  } catch (e) {
    return err({ kind: 'InvalidCursor', input: raw, reason: 'base64-decode-failed' });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return err({ kind: 'InvalidCursor', input: raw, reason: 'json-parse-failed' });
  }
  try {
    return ok(validate(parsed));
  } catch (e) {
    return err({
      kind: 'InvalidCursor',
      input: raw,
      reason: e instanceof Error ? e.message : 'shape-mismatch',
    });
  }
}
