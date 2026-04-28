/**
 * Discriminated union for operations with a knowable failure mode.
 *
 * Parsers, services, and any operation that can fail in a typed way return
 * `Result<T, E>`. Throw is reserved for genuine programmer errors and
 * invariant violations (see ADR 0011 and CLAUDE.md).
 *
 * Constructors are free functions — `ok(value)` and `err(error)` — and there
 * are no methods on Result objects. Errors carried in `Err` are tagged plain
 * objects per ADR 0011; see the neighboring currency, money, and oib modules
 * for canonical examples once they land.
 */

export type Ok<T> = { readonly kind: 'ok'; readonly value: T };
export type Err<E> = { readonly kind: 'err'; readonly error: E };
export type Result<T, E> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T> {
  return { kind: 'ok', value };
}

export function err<E>(error: E): Err<E> {
  return { kind: 'err', error };
}

export function isOk<T, E>(result: Result<T, E>): result is Ok<T> {
  return result.kind === 'ok';
}

export function isErr<T, E>(result: Result<T, E>): result is Err<E> {
  return result.kind === 'err';
}

export function map<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  return result.kind === 'ok' ? ok(fn(result.value)) : result;
}

export function mapErr<T, E, F>(result: Result<T, E>, fn: (error: E) => F): Result<T, F> {
  return result.kind === 'err' ? err(fn(result.error)) : result;
}

export function andThen<T, U, E>(
  result: Result<T, E>,
  fn: (value: T) => Result<U, E>,
): Result<U, E> {
  return result.kind === 'ok' ? fn(result.value) : result;
}

export function match<T, E, R>(
  result: Result<T, E>,
  handlers: { ok: (value: T) => R; err: (error: E) => R },
): R {
  return result.kind === 'ok' ? handlers.ok(result.value) : handlers.err(result.error);
}
