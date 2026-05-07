import { describe, expect, it } from 'vitest';
import { canonicalJsonStringify } from './canonical-json.js';

describe('canonicalJsonStringify — determinism', () => {
  it('sorts object keys alphabetically', () => {
    expect(canonicalJsonStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJsonStringify({ a: 2, b: 1 })).toBe('{"a":2,"b":1}');
  });

  it('two equivalent objects with different insertion order produce identical strings', () => {
    const o1 = { name: 'X', age: 30, role: 'admin' };
    const o2 = { role: 'admin', age: 30, name: 'X' };
    expect(canonicalJsonStringify(o1)).toBe(canonicalJsonStringify(o2));
  });

  it('sorts nested objects recursively', () => {
    const input = { z: { y: 1, x: 2 }, a: { d: 3, c: 4 } };
    expect(canonicalJsonStringify(input)).toBe('{"a":{"c":4,"d":3},"z":{"x":2,"y":1}}');
  });

  it('sorts at every level for deeply nested objects', () => {
    const input = { z: { z: { z: 1, a: 2 }, a: 3 }, a: 4 };
    expect(canonicalJsonStringify(input)).toBe('{"a":4,"z":{"a":3,"z":{"a":2,"z":1}}}');
  });

  it('preserves array order; does NOT sort array elements', () => {
    expect(canonicalJsonStringify([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJsonStringify(['c', 'a', 'b'])).toBe('["c","a","b"]');
  });

  it('sorts objects nested inside arrays', () => {
    const input = [
      { b: 1, a: 2 },
      { d: 3, c: 4 },
    ];
    expect(canonicalJsonStringify(input)).toBe('[{"a":2,"b":1},{"c":4,"d":3}]');
  });
});

describe('canonicalJsonStringify — primitives', () => {
  it('serializes null, true, false', () => {
    expect(canonicalJsonStringify(null)).toBe('null');
    expect(canonicalJsonStringify(true)).toBe('true');
    expect(canonicalJsonStringify(false)).toBe('false');
  });

  it('serializes strings (with escapes) like JSON.stringify', () => {
    expect(canonicalJsonStringify('hello')).toBe('"hello"');
    expect(canonicalJsonStringify('he"llo')).toBe('"he\\"llo"');
    expect(canonicalJsonStringify('back\\slash')).toBe('"back\\\\slash"');
    expect(canonicalJsonStringify('tab\there')).toBe('"tab\\there"');
  });

  it('serializes unicode strings correctly', () => {
    expect(canonicalJsonStringify('café — €100')).toBe('"café — €100"');
    expect(canonicalJsonStringify('日本語')).toBe('"日本語"');
  });

  it('serializes integer and float numbers', () => {
    expect(canonicalJsonStringify(0)).toBe('0');
    expect(canonicalJsonStringify(42)).toBe('42');
    expect(canonicalJsonStringify(-1)).toBe('-1');
    expect(canonicalJsonStringify(3.14)).toBe('3.14');
  });

  it('serializes empty containers', () => {
    expect(canonicalJsonStringify({})).toBe('{}');
    expect(canonicalJsonStringify([])).toBe('[]');
    expect(canonicalJsonStringify({ a: {} })).toBe('{"a":{}}');
    expect(canonicalJsonStringify({ a: [] })).toBe('{"a":[]}');
  });
});

describe('canonicalJsonStringify — rejection', () => {
  it('throws on top-level undefined', () => {
    expect(() => canonicalJsonStringify(undefined)).toThrow(/undefined is not JSON-serializable/);
  });

  it('throws on object with undefined value', () => {
    expect(() => canonicalJsonStringify({ a: 1, b: undefined })).toThrow(
      /undefined is not JSON-serializable/,
    );
  });

  it('throws on undefined inside an array', () => {
    expect(() => canonicalJsonStringify([1, undefined, 3])).toThrow(
      /undefined is not JSON-serializable/,
    );
  });

  it('throws on BigInt', () => {
    expect(() => canonicalJsonStringify(123n)).toThrow(/BigInt values are not JSON-serializable/);
  });

  it('throws on function values', () => {
    expect(() => canonicalJsonStringify(() => 1)).toThrow(
      /function values are not JSON-serializable/,
    );
    expect(() => canonicalJsonStringify({ a: () => 1 })).toThrow(
      /function values are not JSON-serializable/,
    );
  });

  it('throws on Symbol values', () => {
    expect(() => canonicalJsonStringify(Symbol('x'))).toThrow(
      /Symbol values are not JSON-serializable/,
    );
  });

  it('throws on non-finite numbers (NaN / Infinity)', () => {
    expect(() => canonicalJsonStringify(Number.NaN)).toThrow(/non-finite numbers/);
    expect(() => canonicalJsonStringify(Number.POSITIVE_INFINITY)).toThrow(/non-finite numbers/);
  });
});

describe('canonicalJsonStringify — property: permutation invariance', () => {
  // Hand-rolled permutation enumeration so the test is dependency-free.
  function* permutations<T>(arr: T[]): Generator<T[]> {
    if (arr.length <= 1) {
      yield arr.slice();
      return;
    }
    for (let i = 0; i < arr.length; i += 1) {
      const head = arr[i];
      const rest = arr.slice(0, i).concat(arr.slice(i + 1));
      for (const tail of permutations(rest)) {
        const out: T[] = [head as T, ...tail];
        yield out;
      }
    }
  }

  it('any key permutation of an object produces the same string', () => {
    const keys = ['alpha', 'beta', 'gamma', 'delta'];
    const values = [1, 'two', true, null];
    const canonical = canonicalJsonStringify({
      alpha: 1,
      beta: 'two',
      gamma: true,
      delta: null,
    });
    let permutationsChecked = 0;
    for (const perm of permutations(keys)) {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < perm.length; i += 1) {
        const k = perm[i];
        if (k === undefined) continue;
        const idx = keys.indexOf(k);
        obj[k] = values[idx];
      }
      expect(canonicalJsonStringify(obj)).toBe(canonical);
      permutationsChecked += 1;
    }
    expect(permutationsChecked).toBe(24); // 4!
  });
});
