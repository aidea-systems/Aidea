import { describe, expect, it } from 'vitest';
import {
  MissingTenantContextError,
  type TenantContext,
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
