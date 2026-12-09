import {
  type ArticleId,
  type BusinessUnitId,
  type Currency,
  type DiningTableId,
  type Money,
  type ReceiptId,
  type StaffMemberId,
  type TabId,
  type TabLineId,
  add,
  isOk,
  money,
  multiply,
} from '@bi/core';
import type { tabLines } from '../infrastructure/db/tables/tab-lines.js';
import { TAB_STATUSES, type tabs } from '../infrastructure/db/tables/tabs.js';

export { TAB_STATUSES };
export type TabStatus = (typeof TAB_STATUSES)[number];

/** Closed-enum parser for a tab's status. Throws on a value the DB CHECK should have refused. */
export function parseTabStatus(raw: string): TabStatus {
  const found = TAB_STATUSES.find((s) => s === raw);
  if (found === undefined) {
    throw new Error(`parseTabStatus: unknown tab status "${raw}"`);
  }
  return found;
}

/**
 * Most pieces on one line of a tab, either way. Paired with the DB
 * CHECK `tab_lines_quantity_check` in migration 0000 (ADR 0012).
 */
export const TAB_LINE_QUANTITY_MAX = 999;

/**
 * Longest allowed reason for taking something off a tab. Paired with
 * the DB CHECK `tab_lines_kind_consistency_check` in migration 0000.
 */
export const TAB_REMOVAL_REASON_MAX_LENGTH = 200;

/** More lines than this in one request is a mistake, not a round. */
export const TAB_REQUEST_MAX_LINES = 100;

/** Who did something at a table, as it is copied onto the tab. */
export type TabActor = {
  readonly staffMemberId: StaffMemberId;
  readonly name: string;
};

/**
 * Domain shape of a Tab row: what one table has ordered and not yet
 * paid. See docs/modules/table-service.md, "Tab".
 *
 * `closedAt` and `closedBy` are set exactly when the status is not
 * `open`; `receiptId` and `paymentClientRequestId` exactly when it is
 * `paid`. The database holds both.
 */
export type Tab = {
  readonly id: TabId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly diningTableId: DiningTableId;
  readonly status: TabStatus;
  readonly version: number;
  readonly openedAt: Date;
  readonly openedBy: TabActor;
  readonly closedAt: Date | null;
  readonly closedBy: TabActor | null;
  readonly receiptId: ReceiptId | null;
  readonly paymentClientRequestId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export function rowToTab(row: typeof tabs.$inferSelect): Tab {
  const closedBy =
    row.closedByStaffMemberId !== null && row.closedByName !== null
      ? { staffMemberId: row.closedByStaffMemberId, name: row.closedByName }
      : null;
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    diningTableId: row.diningTableId,
    status: parseTabStatus(row.status),
    version: row.version,
    openedAt: row.openedAt,
    openedBy: { staffMemberId: row.openedByStaffMemberId, name: row.openedByName },
    closedAt: row.closedAt,
    closedBy,
    receiptId: row.receiptId,
    paymentClientRequestId: row.paymentClientRequestId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * One thing put on a tab (`quantity` positive, `removesLineId` null) or
 * one thing taken off it (`quantity` negative, with the order line it
 * takes from and the reason). Never changed after it is written.
 */
export type TabLine = {
  readonly id: TabLineId;
  readonly tabId: TabId;
  readonly lineNumber: number;
  readonly articleId: ArticleId;
  readonly quantity: number;
  readonly removesLineId: TabLineId | null;
  readonly removalReason: string | null;
  readonly addedAt: Date;
  readonly addedBy: TabActor;
  readonly clientRequestId: string;
  readonly requestPosition: number;
};

export function rowToTabLine(row: typeof tabLines.$inferSelect): TabLine {
  return {
    id: row.id,
    tabId: row.tabId,
    lineNumber: row.lineNumber,
    articleId: row.articleId,
    quantity: row.quantity,
    removesLineId: row.removesLineId,
    removalReason: row.removalReason,
    addedAt: row.addedAt,
    addedBy: { staffMemberId: row.addedByStaffMemberId, name: row.addedByName },
    clientRequestId: row.clientRequestId,
    requestPosition: row.requestPosition,
  };
}

// ---------------------------------------------------------------------------
// What is on a tab. Pure: the lines are an argument.
// ---------------------------------------------------------------------------

/** An order line and how many of its pieces have not been taken off. */
export type OrderLineLeft = { readonly line: TabLine; readonly left: number };

/**
 * Every order line of a tab with what is left of it: its quantity plus
 * the removals that name it. In line order. A line that was taken off
 * whole is still here, with `left: 0`.
 */
export function whatIsLeft(lines: readonly TabLine[]): OrderLineLeft[] {
  const removed = new Map<TabLineId, number>();
  for (const line of lines) {
    if (line.removesLineId !== null) {
      removed.set(line.removesLineId, (removed.get(line.removesLineId) ?? 0) + line.quantity);
    }
  }
  return lines
    .filter((line) => line.removesLineId === null)
    .sort((a, b) => a.lineNumber - b.lineNumber)
    .map((line) => ({ line, left: line.quantity + (removed.get(line.id) ?? 0) }));
}

/** An article and how many pieces of it are on a tab. */
export type TabArticleQuantity = { readonly articleId: ArticleId; readonly quantity: number };

/**
 * What is on a tab: per article, the sum of what is left of its lines,
 * in the order the articles first appeared. An article of which nothing
 * is left is not in the answer.
 *
 * This is also what a table is charged: the lines of its receipt.
 */
export function whatIsOnTab(lines: readonly TabLine[]): TabArticleQuantity[] {
  const perArticle = new Map<ArticleId, number>();
  for (const { line, left } of whatIsLeft(lines)) {
    perArticle.set(line.articleId, (perArticle.get(line.articleId) ?? 0) + left);
  }
  return [...perArticle.entries()]
    .filter(([, quantity]) => quantity > 0)
    .map(([articleId, quantity]) => ({ articleId, quantity }));
}

/** Pieces to take from one order line. `quantity` is positive. */
export type RemovalPart = { readonly lineId: TabLineId; readonly quantity: number };

/**
 * Which order lines a removal of `quantity` pieces of an article takes
 * from: the article's newest lines first, each down to nothing before
 * the next. `null` when fewer pieces than that are on the tab.
 *
 * Newest first, because what is taken off is nearly always what was
 * just put on by mistake.
 */
export function allocateRemoval(
  lines: readonly TabLine[],
  articleId: ArticleId,
  quantity: number,
): RemovalPart[] | null {
  const candidates = whatIsLeft(lines)
    .filter(({ line, left }) => line.articleId === articleId && left > 0)
    .reverse();
  const parts: RemovalPart[] = [];
  let remaining = quantity;
  for (const { line, left } of candidates) {
    if (remaining === 0) break;
    const take = Math.min(left, remaining);
    parts.push({ lineId: line.id, quantity: take });
    remaining -= take;
  }
  return remaining === 0 ? parts : null;
}

// ---------------------------------------------------------------------------
// A tab as it is shown: with today's names and prices.
// ---------------------------------------------------------------------------

/** What the catalog says about an article today. The shape of `ArticleForSale` this module uses. */
export type ArticleToday = {
  readonly id: ArticleId;
  readonly name: string;
  readonly price: Money;
  readonly isActive: boolean;
};

/**
 * One article on a tab, at today's price. `onSale` is false when the
 * article was taken off sale after it was ordered; it is charged all
 * the same (ADR 0023, decision 4).
 */
export type TabItem = {
  readonly articleId: ArticleId;
  readonly articleName: string;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly lineTotal: Money;
  readonly onSale: boolean;
};

/**
 * A tab with what is on it, as a screen shows it.
 *
 * The amounts are worked out from the price list at the moment of
 * reading and stored nowhere: a tab holds what was ordered, and the
 * receipt, when it is issued, reads the prices itself (ADR 0023,
 * decision 3).
 *
 * `totals` has one amount per currency, in the order the currencies
 * first appear. A venue whose price list is in one currency has one.
 */
export type TabView = {
  readonly tab: Tab;
  readonly items: readonly TabItem[];
  readonly pieces: number;
  readonly totals: readonly Money[];
};

export function buildTabView(
  tab: Tab,
  lines: readonly TabLine[],
  articles: ReadonlyMap<ArticleId, ArticleToday>,
): TabView {
  const items: TabItem[] = [];
  const totals = new Map<Currency, Money>();
  let pieces = 0;

  for (const { articleId, quantity } of whatIsOnTab(lines)) {
    const article = articles.get(articleId);
    if (article === undefined) {
      // tab_lines_article_fk says it exists, and it was found in this
      // unit when it was ordered.
      throw new Error(`buildTabView: article ${articleId} of tab ${tab.id} is missing`);
    }
    const lineTotal = multiply(article.price, BigInt(quantity));
    items.push({
      articleId,
      articleName: article.name,
      quantity,
      unitPrice: article.price,
      lineTotal,
      onSale: article.isActive,
    });
    pieces += quantity;

    const currency = lineTotal.currency;
    const sum = add(totals.get(currency) ?? money(0n, currency), lineTotal);
    if (!isOk(sum)) {
      throw new Error('buildTabView: amounts of one currency did not add up');
    }
    totals.set(currency, sum.value);
  }

  return { tab, items, pieces, totals: [...totals.values()] };
}
