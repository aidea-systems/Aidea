import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request-scoped tenant context. See ADR 0010.
 *
 * Set by the auth middleware via `runWithTenantContext`; read anywhere
 * downstream via `getCurrentTenantContext`. Propagation across async
 * boundaries is handled by Node's AsyncLocalStorage.
 *
 * The shape is deliberately minimal: anything finer-grained (a specific
 * LegalEntity for the current request, a JWT for PostgREST passthrough)
 * does NOT live here. Those are scope-specific and would invite ambient
 * coupling.
 */

export type TenantContext = {
  tenantId: string;
  userId: string;
  roles: readonly string[];
};

export class MissingTenantContextError extends Error {
  override readonly name = 'MissingTenantContextError' as const;
  constructor() {
    super(
      'No tenant context set. Call runWithTenantContext() in the auth middleware ' +
        'before invoking code that needs the current tenant. System jobs that run ' +
        'cross-tenant must use withExplicitTenant(...) instead.',
    );
  }
}

const storage = new AsyncLocalStorage<TenantContext>();

/**
 * Sets the context for the duration of `fn` and restores the previous frame
 * (or absence of one) when `fn` returns. The store is visible to any
 * asynchronous operations created inside `fn`, including `process.nextTick`
 * callbacks and microtasks like Fastify's `done()` lifecycle advancement.
 *
 * Use this everywhere a tenant context needs to be in scope:
 *   - HTTP middleware: callback-style hooks call `runWithTenantContext(ctx,
 *     () => done())` so the rest of the request lifecycle inherits the store.
 *   - System jobs and library helpers: pass a function whose body is the
 *     work that should run inside the frame.
 *
 * Note: an earlier draft of this module also exposed an `enterTenantContext`
 * that called `als.enterWith` for fire-and-forget binding inside async hooks.
 * That primitive was removed because `enterWith` does not propagate to
 * continuations scheduled before the call — and `await` schedules its
 * continuation before any post-await code, so an async hook that awaits
 * before calling `enterWith` (the realistic auth case) ends up with no store
 * visible to the route handler. `runWithTenantContext` does not have this
 * problem because `als.run` establishes the frame before the callback body
 * runs.
 */
export function runWithTenantContext<T>(ctx: TenantContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * Returns the active tenant context, throwing if none is set.
 * Calling this without a context is a programming error — the caller forgot
 * to wrap their work in `runWithTenantContext` (request handlers) or to use
 * `withExplicitTenant` (system jobs / adapters).
 */
export function getCurrentTenantContext(): TenantContext {
  const ctx = storage.getStore();
  if (!ctx) throw new MissingTenantContextError();
  return ctx;
}

/**
 * Returns the active tenant context if one is set, or `undefined` otherwise.
 * Use sparingly — most call sites should use `getCurrentTenantContext` and
 * fail loud if context is missing.
 */
export function tryGetCurrentTenantContext(): TenantContext | undefined {
  return storage.getStore();
}
