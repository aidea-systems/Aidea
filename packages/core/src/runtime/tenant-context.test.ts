import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from 'vitest';
import {
  MissingTenantContextError,
  type TenantContext,
  enterTenantContext,
  getCurrentTenantContext,
  runWithTenantContext,
  tryGetCurrentTenantContext,
} from './tenant-context.js';

const sampleCtx: TenantContext = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  userId: '22222222-2222-2222-2222-222222222222',
  roles: ['owner'],
};

describe('runWithTenantContext / getCurrentTenantContext', () => {
  it('makes the context visible inside the callback', () => {
    runWithTenantContext(sampleCtx, () => {
      expect(getCurrentTenantContext()).toEqual(sampleCtx);
    });
  });

  it('returns the same context object reference inside the frame', () => {
    runWithTenantContext(sampleCtx, () => {
      expect(getCurrentTenantContext()).toBe(sampleCtx);
    });
  });

  it('throws MissingTenantContextError when called outside any frame', () => {
    expect(() => getCurrentTenantContext()).toThrow(MissingTenantContextError);
  });

  it('propagates context across async boundaries (AsyncLocalStorage)', async () => {
    await runWithTenantContext(sampleCtx, async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
      expect(getCurrentTenantContext()).toEqual(sampleCtx);
    });
  });

  it('does not leak context across sibling frames', () => {
    const ctxA: TenantContext = { ...sampleCtx, tenantId: 'tenant-a' };
    const ctxB: TenantContext = { ...sampleCtx, tenantId: 'tenant-b' };
    runWithTenantContext(ctxA, () => {
      expect(getCurrentTenantContext().tenantId).toBe('tenant-a');
    });
    runWithTenantContext(ctxB, () => {
      expect(getCurrentTenantContext().tenantId).toBe('tenant-b');
    });
    expect(() => getCurrentTenantContext()).toThrow(MissingTenantContextError);
  });
});

describe('enterTenantContext', () => {
  // enterWith binds the store for the rest of the current async chain.
  // To avoid leaking context into other tests, each case below runs inside
  // its own AsyncLocalStorage frame via runWithTenantContext-style isolation
  // (here we use a fresh ALS scope by wrapping in an async IIFE inside
  // a runWithTenantContext call with a sentinel context, then enterTenantContext
  // overwrites it for the inner chain).

  it('makes the context visible after the function returns (same async chain)', async () => {
    // Sentinel outer frame so leakage from enterTenantContext doesn't hit other tests.
    await new AsyncLocalStorage<unknown>().run(undefined, async () => {
      await runWithTenantContext(
        { tenantId: 'sentinel', userId: 'sentinel', roles: [] },
        async () => {
          const inner: TenantContext = {
            tenantId: '33333333-3333-3333-3333-333333333333',
            userId: '44444444-4444-4444-4444-444444444444',
            roles: ['owner'],
          };
          enterTenantContext(inner);
          // No callback wrapping — context is bound for the rest of this chain.
          expect(getCurrentTenantContext()).toEqual(inner);
          await Promise.resolve();
          expect(getCurrentTenantContext()).toEqual(inner);
        },
      );
    });
  });

  it('overrides any prior frame for the rest of the chain', async () => {
    const outer = sampleCtx;
    const inner: TenantContext = { ...sampleCtx, tenantId: 'inner-tenant' };
    await runWithTenantContext(outer, async () => {
      expect(getCurrentTenantContext().tenantId).toBe(outer.tenantId);
      enterTenantContext(inner);
      expect(getCurrentTenantContext().tenantId).toBe('inner-tenant');
    });
  });
});

describe('tryGetCurrentTenantContext', () => {
  it('returns undefined when no context is set', () => {
    expect(tryGetCurrentTenantContext()).toBeUndefined();
  });

  it('returns the context when one is set', () => {
    runWithTenantContext(sampleCtx, () => {
      expect(tryGetCurrentTenantContext()).toEqual(sampleCtx);
    });
  });
});
