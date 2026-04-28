import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type Err,
  type Ok,
  type Result,
  andThen,
  err,
  isErr,
  isOk,
  map,
  mapErr,
  match,
  ok,
} from './result.js';

describe('ok / err constructors', () => {
  it('ok produces a correctly shaped Ok', () => {
    expect(ok(42)).toEqual({ kind: 'ok', value: 42 });
  });

  it('err produces a correctly shaped Err', () => {
    expect(err('boom')).toEqual({ kind: 'err', error: 'boom' });
  });
});

describe('isOk / isErr', () => {
  it('isOk returns true for Ok and narrows the type', () => {
    const r: Result<number, string> = ok(1);
    expect(isOk(r)).toBe(true);
    expect(isErr(r)).toBe(false);
    if (isOk(r)) {
      expectTypeOf(r).toEqualTypeOf<Ok<number>>();
      expectTypeOf(r.value).toEqualTypeOf<number>();
    }
  });

  it('isErr returns true for Err and narrows the type', () => {
    const r: Result<number, string> = err('boom');
    expect(isErr(r)).toBe(true);
    expect(isOk(r)).toBe(false);
    if (isErr(r)) {
      expectTypeOf(r).toEqualTypeOf<Err<string>>();
      expectTypeOf(r.error).toEqualTypeOf<string>();
    }
  });
});

describe('map', () => {
  it('transforms the value of an Ok', () => {
    expect(map(ok(2), (x) => x * 3)).toEqual(ok(6));
  });

  it('passes Err through unchanged', () => {
    const input: Result<number, string> = err('boom');
    expect(map(input, (x: number) => x * 3)).toEqual(err('boom'));
  });
});

describe('mapErr', () => {
  it('transforms the error of an Err', () => {
    const input: Result<number, string> = err('boom');
    expect(mapErr(input, (e: string) => e.length)).toEqual(err(4));
  });

  it('passes Ok through unchanged', () => {
    const input: Result<number, string> = ok(2);
    expect(mapErr(input, (e: string) => e.length)).toEqual(ok(2));
  });
});

describe('andThen', () => {
  it('Ok → Ok continues the chain', () => {
    expect(andThen(ok(2), (x) => ok(x * 3))).toEqual(ok(6));
  });

  it('Ok → Err propagates the error', () => {
    const result = andThen(ok(2), (_): Result<number, string> => err('boom'));
    expect(result).toEqual(err('boom'));
  });

  it('Err → * short-circuits without invoking fn', () => {
    const fn = vi.fn((_: number): Result<number, string> => ok(99));
    const input: Result<number, string> = err('boom');
    expect(andThen(input, fn)).toEqual(err('boom'));
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('match', () => {
  it('routes Ok to the ok handler', () => {
    const r: Result<number, string> = ok(42);
    expect(
      match(r, {
        ok: (n) => `ok:${n}`,
        err: (e) => `err:${e}`,
      }),
    ).toBe('ok:42');
  });

  it('routes Err to the err handler', () => {
    const r: Result<number, string> = err('boom');
    expect(
      match(r, {
        ok: (n) => `ok:${n}`,
        err: (e) => `err:${e}`,
      }),
    ).toBe('err:boom');
  });

  it('supports void-returning handlers for side effects', () => {
    let observed: string | null = null;
    const r: Result<number, string> = ok(42);
    match(r, {
      ok: (n) => {
        observed = `ok:${n}`;
      },
      err: (e) => {
        observed = `err:${e}`;
      },
    });
    expect(observed).toBe('ok:42');
  });

  it('unifies the return types of both handlers', () => {
    const r: Result<number, string> = ok(42);
    const out = match(r, {
      ok: (n) => n,
      err: (_) => 0,
    });
    expectTypeOf(out).toEqualTypeOf<number>();
    expect(out).toBe(42);
  });
});

describe('composition', () => {
  it('chains map then andThen with E = never', () => {
    const result = andThen(
      map(ok(1), (x) => x + 1),
      (x) => ok(x * 2),
    );
    expect(result).toEqual(ok(4));
  });

  it('preserves the error type through map + andThen', () => {
    type FooError = { kind: 'Foo'; reason: string };
    // `as` widens past the const-narrowing so E stays inferable through the chain.
    const start = ok(1) as Result<number, FooError>;
    const result = andThen(
      map(start, (x) => x + 1),
      (x): Result<number, FooError> => ok(x * 2),
    );
    expectTypeOf(result).toEqualTypeOf<Result<number, FooError>>();
    expect(result).toEqual(ok(4));
  });

  it('short-circuits at the middle step and skips the third', () => {
    type FooError = { kind: 'Foo'; reason: string };
    const start = ok(1) as Result<number, FooError>;
    const thirdStep = vi.fn((x: number): Result<number, FooError> => ok(x + 100));
    const middle = andThen(
      map(start, (x) => x + 1),
      (_): Result<number, FooError> => err({ kind: 'Foo', reason: 'mid' }),
    );
    const result = andThen(middle, thirdStep);
    expectTypeOf(result).toEqualTypeOf<Result<number, FooError>>();
    expect(result).toEqual(err({ kind: 'Foo', reason: 'mid' }));
    expect(thirdStep).not.toHaveBeenCalled();
  });
});
