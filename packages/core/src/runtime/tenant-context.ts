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
 * Synchronous nested scope. Sets the context for the duration of `fn` and
 * restores the previous frame (or absence of one) when `fn` returns. Use this
 * in tests, system jobs, library helpers, and anywhere the frame should close
 * with the callback.
 *
 * For HTTP request lifetimes — where the frame must persist for the rest of
 * the request without wrapping handlers in a callback — use
 * `enterTenantContext` instead.
 */
export function runWithTenantContext<T>(ctx: TenantContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * Fire-and-forget: binds the context for the rest of the current async chain
 * via `als.enterWith`. Returns immediately; subsequent code in the same
 * request lifecycle (Fastify handlers, onResponse hooks, error handlers) sees
 * the context via `getCurrentTenantContext`.
 *
 * Use this only in HTTP-style hooks (e.g., the auth middleware's onRequest).
 * Anywhere else, prefer `runWithTenantContext` so the frame closes when the
 * scope ends.
 */
export function enterTenantContext(ctx: TenantContext): void {
  storage.enterWith(ctx);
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
