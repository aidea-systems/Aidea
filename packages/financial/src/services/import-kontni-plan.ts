import {
  type AccountId,
  type Currency,
  type LegalEntityId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Account, normalBalanceFor } from '../domain/account.js';
import type { Database } from '../infrastructure/db/client.js';
import type { AccountType } from '../infrastructure/db/tables/accounts.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findAccountByCode,
  insertAccount,
  isAccountCodeUniqueViolation,
} from '../infrastructure/repositories/account-repository.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';

const ACCOUNT_TYPES: readonly AccountType[] = [
  'asset',
  'liability',
  'equity',
  'revenue',
  'expense',
];

export type KontniPlanEntry = {
  code: string;
  name: string;
  accountType: AccountType;
  isPostable: boolean;
  parent: string | null;
  description?: string | null;
  currency?: Currency;
};

export type ImportKontniPlanInput = {
  legalEntityId: LegalEntityId;
  accounts: ReadonlyArray<KontniPlanEntry>;
};

export type ImportKontniPlanResult = {
  created: number;
  skipped: number;
  total: number;
};

export type ImportKontniPlanError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'DuplicateCodeInImport'; code: string }
  | { kind: 'ParentCodeNotInImport'; childCode: string; parentCode: string }
  | { kind: 'InvalidAccountType'; code: string; accountType: string }
  | { kind: 'CycleDetected'; code: string };

/**
 * Import a Croatian Kontni plan (chart of accounts) into the given
 * LegalEntity.
 *
 * First-run semantics: every account in the input is missing in the LE,
 * so all get created in topological order inside a single transaction.
 * Either all succeed or none — a mid-batch failure rolls back the
 * entire import. The atomicity is load-bearing: the chart of accounts
 * is a coherent reference structure; partial state would mean some
 * postings refer to accounts that don't exist or break the hierarchy
 * mid-tree.
 *
 * Rerun semantics: every account is checked individually by
 * `(legalEntityId, code)`. Pre-existing accounts are reported as
 * `skipped`; absent ones get created. AccountCodeAlreadyExists from
 * the unique-constraint check is treated as `skipped` (race with a
 * concurrent import, defensively handled). Re-running with new entries
 * added since the previous import: the previously-created accounts are
 * skipped; only the new ones are created — if any new one fails the
 * whole transaction rolls back, which means none of the new ones land.
 * Pre-existing accounts are unaffected because they were committed by
 * a previous run.
 *
 * Pre-validation runs without DB interaction: duplicate codes within
 * the input, parent codes that don't appear in the input, account_type
 * values outside the closed set, and cycles in the parent reference
 * graph. Validation failure returns err immediately; no transaction
 * is opened.
 *
 * Updating existing accounts via this importer is intentionally out of
 * scope. The chart of accounts is maintained through the dedicated
 * update / lifecycle services once an account exists; the importer's
 * job is bulk creation.
 */
export async function importKontniPlan(
  db: Database,
  input: ImportKontniPlanInput,
): Promise<Result<ImportKontniPlanResult, ImportKontniPlanError>> {
  // ---- Pre-validation (no DB interaction) ----
  const codeSet = new Set<string>();
  for (const entry of input.accounts) {
    if (codeSet.has(entry.code)) {
      return err({ kind: 'DuplicateCodeInImport', code: entry.code });
    }
    codeSet.add(entry.code);
    if (!ACCOUNT_TYPES.includes(entry.accountType)) {
      return err({
        kind: 'InvalidAccountType',
        code: entry.code,
        accountType: String(entry.accountType),
      });
    }
  }
  for (const entry of input.accounts) {
    if (entry.parent !== null && !codeSet.has(entry.parent)) {
      return err({
        kind: 'ParentCodeNotInImport',
        childCode: entry.code,
        parentCode: entry.parent,
      });
    }
  }

  const sortResult = topologicalSort(input.accounts);
  if (!isOk(sortResult)) return sortResult;
  const ordered = sortResult.value;

  // ---- Transactional import ----
  // Single outer withTenantTx so a mid-batch failure rolls back every
  // account inserted in this run. We replicate createAccount's logic
  // inline here — the importer's contract differs from createAccount's
  // (idempotent skip vs error on duplicate) and inlining keeps the
  // batch atomic. The duplication is acceptable for this single
  // bulk-creation path.
  type Outcome = Result<ImportKontniPlanResult, ImportKontniPlanError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
    if (legalEntity === null || !legalEntity.isActive) {
      return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
    }

    let created = 0;
    let skipped = 0;
    const codeToAccount = new Map<string, Account>();

    for (const entry of ordered) {
      // Idempotency: pre-existing → skip.
      const existing = await findAccountByCode(tx, input.legalEntityId, entry.code);
      if (existing !== null) {
        codeToAccount.set(entry.code, existing);
        skipped++;
        continue;
      }

      // Parent resolution: in-memory map first; fall back to DB lookup
      // for parents that pre-existed before this run.
      let parentId: AccountId | null = null;
      if (entry.parent !== null) {
        const fromMap = codeToAccount.get(entry.parent);
        if (fromMap) {
          parentId = fromMap.id;
        } else {
          const fallback = await findAccountByCode(tx, input.legalEntityId, entry.parent);
          if (fallback === null) {
            // Topological sort guarantees parent comes first; this is
            // unreachable for non-cyclic input. The throw signals a
            // logic bug rather than a domain outcome.
            throw new Error(
              `importKontniPlan: parent ${entry.parent} of ${entry.code} not found mid-import`,
            );
          }
          parentId = fallback.id;
          codeToAccount.set(entry.parent, fallback);
        }
      }

      try {
        const account = await insertAccount(tx, {
          tenantId: ctx.tenantId,
          legalEntityId: input.legalEntityId,
          code: entry.code,
          name: entry.name,
          parentId,
          accountType: entry.accountType,
          normalBalance: normalBalanceFor(entry.accountType),
          isPostable: entry.isPostable,
          currency: entry.currency ?? null,
          description: entry.description ?? null,
        });
        codeToAccount.set(entry.code, account);
        created++;
      } catch (e: unknown) {
        if (isAccountCodeUniqueViolation(e)) {
          // Race with a concurrent import. Treat as skipped.
          const racing = await findAccountByCode(tx, input.legalEntityId, entry.code);
          if (racing === null) throw e;
          codeToAccount.set(entry.code, racing);
          skipped++;
          continue;
        }
        throw e;
      }
    }

    return ok({ created, skipped, total: ordered.length });
  });
}

/**
 * DFS-based topological sort. Returns the input reordered so parents
 * come before children. Detects cycles and returns err with the
 * offending code.
 *
 * Iterative implementation with an explicit stack to avoid recursion
 * limits on deep trees. O(n²) in the children-lookup step; fine for the
 * curated ~40-account subset and for full Kontni plans (~500 max). If
 * the importer ever handles larger inputs we'd build a parent→children
 * map upfront.
 */
function topologicalSort(
  entries: ReadonlyArray<KontniPlanEntry>,
): Result<readonly KontniPlanEntry[], ImportKontniPlanError> {
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const postOrder: KontniPlanEntry[] = [];

  type Frame = { entry: KontniPlanEntry; childIdx: number; children: KontniPlanEntry[] };

  function childrenOf(parentCode: string): KontniPlanEntry[] {
    return entries.filter((c) => c.parent === parentCode);
  }

  for (const root of entries) {
    if (visited.has(root.code)) continue;

    const stack: Frame[] = [{ entry: root, childIdx: 0, children: childrenOf(root.code) }];
    onStack.add(root.code);

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      if (top.childIdx >= top.children.length) {
        visited.add(top.entry.code);
        onStack.delete(top.entry.code);
        postOrder.push(top.entry);
        stack.pop();
        continue;
      }
      const child = top.children[top.childIdx];
      top.childIdx++;
      if (!child) continue;
      if (visited.has(child.code)) continue;
      if (onStack.has(child.code)) {
        return err({ kind: 'CycleDetected', code: child.code });
      }
      onStack.add(child.code);
      stack.push({ entry: child, childIdx: 0, children: childrenOf(child.code) });
    }
  }

  // Post-order yields leaves first, parents last. Reverse for parents-first.
  return ok(postOrder.reverse());
}
