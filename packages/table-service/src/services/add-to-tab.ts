import {
  type ArticleId,
  type BusinessUnitId,
  type DiningTableId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import type { Database } from '@bi/db';
import { TAB_LINE_QUANTITY_MAX, TAB_REQUEST_MAX_LINES } from '../domain/tab.js';
import { lockDiningTableById } from '../infrastructure/repositories/dining-table-repository.js';
import {
  bumpTabVersion,
  findOpenTabOfTable,
  findTabById,
  findTabIdOfRequest,
  insertTab,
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

export type AddToTabLineInput = {
  articleId: ArticleId;
  /** A whole number of pieces, 1 to `TAB_LINE_QUANTITY_MAX`. */
  quantity: number;
};

/**
 * What a client sends to put something on a table. Articles and
 * quantities, never amounts. `clientRequestId` is a UUID the client
 * makes up for this request and sends again unchanged if it has to
 * repeat it.
 */
export type AddToTabInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  diningTableId: DiningTableId;
  clientRequestId: string;
  lines: readonly AddToTabLineInput[];
};

/**
 * Why something was not put on a table. `lineNumber` is the line's
 * position in the input, counted from 1.
 *
 *   - `ArticleNotFound` also covers an article of another business unit.
 *   - `ArticleNotOnSale`: only what is on sale can be ordered. (What was
 *     ordered while it was on sale is charged all the same.)
 */
export type AddToTabError =
  | StaffSessionError
  | BusinessUnitGateError
  | DiningTableNotFoundError
  | { kind: 'DiningTableInactive'; id: DiningTableId }
  | { kind: 'NoLines' }
  | { kind: 'TooManyLines'; max: number }
  | { kind: 'InvalidQuantity'; lineNumber: number }
  | { kind: 'ArticleNotFound'; lineNumber: number; articleId: ArticleId }
  | { kind: 'ArticleNotOnSale'; lineNumber: number; articleId: ArticleId };

/**
 * Put something on a table (docs/modules/table-service.md, "Putting
 * something on a table"). If the table has no open tab, this opens one.
 *
 * What it guarantees:
 *
 *   - **One open tab per table.** The table's row is locked before the
 *     open tab is looked up, so two tablets adding to an empty table at
 *     once write to one tab.
 *   - **Safe to repeat.** A request whose id was already written
 *     answers with the tab it was written to, `repeated: true`, and
 *     writes nothing. The two requests are not compared.
 *   - **No amounts.** The lines hold articles and quantities; the
 *     totals in the answer are today's prices, worked out on reading.
 *
 * Anyone logged in at the venue may add; no OIB is needed.
 *
 * `clientRequestId` must be a UUID; the HTTP layer validates it, and
 * anything else here is a programming error and throws.
 *
 * Tenant context required.
 */
export async function addToTab(
  db: Database,
  deps: Pick<TableServiceDeps, 'clock' | 'businessUnits' | 'staffSessions' | 'articles'>,
  input: AddToTabInput,
): Promise<Result<TabChange, AddToTabError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('addToTab: clientRequestId must be a UUID');
  }
  const { businessUnitId, diningTableId, clientRequestId } = input;

  type Outcome = Result<TabChange, AddToTabError>;
  return withRequestRaceRetry(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    // 1. Who.
    const actor = await requireLoggedIn(tx, deps, businessUnitId, input.staffSessionToken);
    if (!isOk(actor)) return err(actor.error);

    // 2. Where. The table's row is locked from here on.
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const table = await lockDiningTableById(tx, businessUnitId, diningTableId);
    if (table === null) return err({ kind: 'DiningTableNotFound', id: diningTableId });

    // 3. Repeat. Asked under the lock: a copy of this request for the
    // same table has either committed or not started.
    const writtenTo = await findTabIdOfRequest(tx, businessUnitId, clientRequestId);
    if (writtenTo !== null) {
      const tab = await findTabById(tx, businessUnitId, writtenTo);
      if (tab === null) {
        throw new Error(`addToTab: tab ${writtenTo} of a written request is missing`);
      }
      return ok({ ...(await viewOfTab(tx, deps, tab)), repeated: true });
    }

    if (!table.isActive) return err({ kind: 'DiningTableInactive', id: diningTableId });

    // 4. What.
    if (input.lines.length === 0) return err({ kind: 'NoLines' });
    if (input.lines.length > TAB_REQUEST_MAX_LINES) {
      return err({ kind: 'TooManyLines', max: TAB_REQUEST_MAX_LINES });
    }
    for (const [index, line] of input.lines.entries()) {
      const q = line.quantity;
      if (!Number.isInteger(q) || q < 1 || q > TAB_LINE_QUANTITY_MAX) {
        return err({ kind: 'InvalidQuantity', lineNumber: index + 1 });
      }
    }
    const articleIds = [...new Set(input.lines.map((line) => line.articleId))];
    const articles = new Map(
      (await deps.articles.findArticles(tx, businessUnitId, articleIds)).map((a) => [a.id, a]),
    );
    for (const [index, line] of input.lines.entries()) {
      const article = articles.get(line.articleId);
      if (article === undefined) {
        return err({ kind: 'ArticleNotFound', lineNumber: index + 1, articleId: line.articleId });
      }
      if (!article.isActive) {
        return err({ kind: 'ArticleNotOnSale', lineNumber: index + 1, articleId: line.articleId });
      }
    }

    // 5. The table's open tab, or a new one.
    const now = deps.clock();
    const tab =
      (await findOpenTabOfTable(tx, table.id)) ??
      (await insertTab(tx, {
        tenantId: ctx.tenantId,
        businessUnitId,
        diningTableId: table.id,
        openedAt: now,
        openedBy: actor.value,
      }));

    // 6. Write. The version first: see `bumpTabVersion`.
    const existing = await listTabLines(tx, tab.id);
    const lastLineNumber = existing.reduce((max, line) => Math.max(max, line.lineNumber), 0);
    await bumpTabVersion(tx, tab.id);
    await insertTabLines(
      tx,
      tab,
      lastLineNumber,
      { clientRequestId, addedAt: now, addedBy: actor.value },
      input.lines.map((line) => ({
        articleId: line.articleId,
        quantity: line.quantity,
        removesLineId: null,
        removalReason: null,
      })),
    );

    const written = await findTabById(tx, businessUnitId, tab.id);
    if (written === null) {
      throw new Error(`addToTab: tab ${tab.id} disappeared mid-transaction`);
    }
    return ok({ ...(await viewOfTab(tx, deps, written)), repeated: false });
  });
}
