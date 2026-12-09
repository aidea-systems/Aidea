import {
  type ArticleId,
  type BusinessUnitId,
  type DiningTableId,
  type Result,
  err,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import type { Database } from '@bi/db';
import {
  TAB_LINE_QUANTITY_MAX,
  TAB_REMOVAL_REASON_MAX_LENGTH,
  allocateRemoval,
  whatIsOnTab,
} from '../domain/tab.js';
import { lockDiningTableById } from '../infrastructure/repositories/dining-table-repository.js';
import {
  bumpTabVersion,
  closeTab,
  findOpenTabOfTable,
  findTabById,
  findTabIdOfRequest,
  insertTabLines,
  listTabLines,
} from '../infrastructure/repositories/tab-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import {
  type DiningTableNotFoundError,
  type StaffSessionError,
  type TabChange,
  requireLoggedIn,
  viewOfTab,
  withRequestRaceRetry,
} from './tab-steps.js';
import type { TableServiceDeps } from './table-service-deps.js';

/**
 * What a client sends to take something off a table: how many pieces
 * of which article, and why. `reason` must already be trimmed.
 */
export type RemoveFromTabInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  diningTableId: DiningTableId;
  clientRequestId: string;
  articleId: ArticleId;
  /** A whole number of pieces, 1 to `TAB_LINE_QUANTITY_MAX`. */
  quantity: number;
  reason: string;
};

/**
 * Why nothing was taken off. `NotOnTab` says how many pieces of the
 * article the tab holds, which is fewer than was asked for (or none).
 */
export type RemoveFromTabError =
  | StaffSessionError
  | BusinessUnitGateError
  | DiningTableNotFoundError
  | { kind: 'InvalidQuantity' }
  | { kind: 'InvalidRemovalReason' }
  | { kind: 'NoOpenTab'; diningTableId: DiningTableId }
  | { kind: 'NotOnTab'; articleId: ArticleId; onTab: number };

/**
 * Take something off a table (docs/modules/table-service.md, "Taking
 * something off"; ADR 0023, decision 5).
 *
 * Nothing is deleted. The pieces are taken from the article's order
 * lines, newest first, by writing one removal line per order line
 * touched, each naming the line it takes from, with who did it and
 * why. If nothing is left on the tab afterwards, the tab becomes
 * `emptied` and the table is free.
 *
 * Safe to repeat, like `addToTab`. Anyone logged in at the venue may do
 * it; the reason is not optional.
 *
 * Tenant context required.
 */
export async function removeFromTab(
  db: Database,
  deps: Pick<TableServiceDeps, 'clock' | 'businessUnits' | 'staffSessions' | 'articles'>,
  input: RemoveFromTabInput,
): Promise<Result<TabChange, RemoveFromTabError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('removeFromTab: clientRequestId must be a UUID');
  }
  const { businessUnitId, diningTableId, clientRequestId, articleId, quantity, reason } = input;

  type Outcome = Result<TabChange, RemoveFromTabError>;
  return withRequestRaceRetry(db, async (tx): Promise<Outcome> => {
    const actor = await requireLoggedIn(tx, deps, businessUnitId, input.staffSessionToken);
    if (!isOk(actor)) return err(actor.error);

    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const table = await lockDiningTableById(tx, businessUnitId, diningTableId);
    if (table === null) return err({ kind: 'DiningTableNotFound', id: diningTableId });

    // Repeat, under the lock.
    const writtenTo = await findTabIdOfRequest(tx, businessUnitId, clientRequestId);
    if (writtenTo !== null) {
      const tab = await findTabById(tx, businessUnitId, writtenTo);
      if (tab === null) {
        throw new Error(`removeFromTab: tab ${writtenTo} of a written request is missing`);
      }
      return ok({ ...(await viewOfTab(tx, deps, tab)), repeated: true });
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > TAB_LINE_QUANTITY_MAX) {
      return err({ kind: 'InvalidQuantity' });
    }
    if (
      reason.length === 0 ||
      reason.length > TAB_REMOVAL_REASON_MAX_LENGTH ||
      reason !== reason.trim()
    ) {
      return err({ kind: 'InvalidRemovalReason' });
    }

    const tab = await findOpenTabOfTable(tx, table.id);
    if (tab === null) return err({ kind: 'NoOpenTab', diningTableId });

    const lines = await listTabLines(tx, tab.id);
    const parts = allocateRemoval(lines, articleId, quantity);
    if (parts === null) {
      const onTab = whatIsOnTab(lines).find((item) => item.articleId === articleId)?.quantity ?? 0;
      return err({ kind: 'NotOnTab', articleId, onTab });
    }

    const now = deps.clock();
    const lastLineNumber = lines.reduce((max, line) => Math.max(max, line.lineNumber), 0);
    await bumpTabVersion(tx, tab.id);
    await insertTabLines(
      tx,
      tab,
      lastLineNumber,
      { clientRequestId, addedAt: now, addedBy: actor.value },
      parts.map((part) => ({
        articleId,
        quantity: -part.quantity,
        removesLineId: part.lineId,
        removalReason: reason,
      })),
    );

    // A tab with nothing on it is not a tab.
    const after = await listTabLines(tx, tab.id);
    if (whatIsOnTab(after).length === 0) {
      await closeTab(tx, tab.id, now, actor.value, { status: 'emptied' });
    }

    const written = await findTabById(tx, businessUnitId, tab.id);
    if (written === null) {
      throw new Error(`removeFromTab: tab ${tab.id} disappeared mid-transaction`);
    }
    return ok({ ...(await viewOfTab(tx, deps, written)), repeated: false });
  });
}
