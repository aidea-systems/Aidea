import type { LegalEntityId, Oib } from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * What another module is allowed to know about a legal entity. `oib` is
 * the company's tax number: whoever issues a document in its name
 * (the till, a receipt) needs it.
 */
export type LegalEntitySummary = {
  readonly id: LegalEntityId;
  readonly name: string;
  readonly oib: Oib;
  readonly isActive: boolean;
};

/**
 * Read access to legal entities for other modules.
 *
 * Another module that references a legal entity uses this to check that
 * it exists and is active, instead of reading the financial module's
 * tables itself (ADR 0018). The caller passes its own open tenant
 * transaction, so the lookup sees exactly what the caller's write will
 * see and stays inside the caller's tenant under RLS.
 *
 * The implementation lives in `@bi/financial` and is supplied by the
 * composition root.
 */
export type LegalEntityLookup = {
  /**
   * The legal entity with this id, or `null` when there is none visible
   * to `tx`'s tenant. Inactive legal entities are returned with
   * `isActive: false`; whether that is acceptable is the caller's rule.
   */
  findLegalEntity(tx: TenantTx, id: LegalEntityId): Promise<LegalEntitySummary | null>;
};
