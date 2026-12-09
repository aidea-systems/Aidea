import type {
  ArticleId,
  BusinessUnitId,
  DiningTableId,
  ReceiptId,
  TabId,
  TabLineId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  type Tab,
  type TabActor,
  type TabLine,
  type TabStatus,
  rowToTab,
  rowToTabLine,
} from '../../domain/tab.js';
import { tabLines } from '../db/tables/tab-lines.js';
import { tabs } from '../db/tables/tabs.js';

/** The tab with this id **in this business unit**, whatever its status. */
export async function findTabById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TabId,
): Promise<Tab | null> {
  const rows = await tx
    .select()
    .from(tabs)
    .where(and(eq(tabs.id, id), eq(tabs.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToTab(row) : null;
}

/** The open tab of a table, or `null`. There is at most one (`tabs_one_open_per_table`). */
export async function findOpenTabOfTable(
  tx: TenantTx,
  diningTableId: DiningTableId,
): Promise<Tab | null> {
  const rows = await tx
    .select()
    .from(tabs)
    .where(and(eq(tabs.diningTableId, diningTableId), eq(tabs.status, 'open')))
    .limit(1);
  const row = rows[0];
  return row ? rowToTab(row) : null;
}

/** Every open tab of a business unit. For the floor. */
export async function listOpenTabs(tx: TenantTx, businessUnitId: BusinessUnitId): Promise<Tab[]> {
  const rows = await tx
    .select()
    .from(tabs)
    .where(and(eq(tabs.businessUnitId, businessUnitId), eq(tabs.status, 'open')));
  return rows.map(rowToTab);
}

export type TabInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  diningTableId: DiningTableId;
  openedAt: Date;
  openedBy: TabActor;
};

/** Open a tab on a table. **The caller holds the table's row.** */
export async function insertTab(tx: TenantTx, data: TabInsertData): Promise<Tab> {
  const inserted = await tx
    .insert(tabs)
    .values({
      tenantId: data.tenantId,
      businessUnitId: data.businessUnitId,
      diningTableId: data.diningTableId,
      openedAt: data.openedAt,
      openedByStaffMemberId: data.openedBy.staffMemberId,
      openedByName: data.openedBy.name,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertTab: returning() yielded no row');
  }
  return rowToTab(row);
}

/**
 * Raise a tab's version by one. Done before the lines of the request
 * are inserted, so that this transaction holds the tab's row for
 * writing before the insert trigger asks to share it.
 */
export async function bumpTabVersion(tx: TenantTx, id: TabId): Promise<void> {
  await tx
    .update(tabs)
    .set({ version: sql`${tabs.version} + 1`, updatedAt: sql`now()` })
    .where(eq(tabs.id, id));
}

export type TabClosing =
  | { status: 'paid'; receiptId: ReceiptId; paymentClientRequestId: string }
  | { status: 'emptied' };

/** Close an open tab: paid with a receipt, or emptied. Final (`tabs_closed_immutable`). */
export async function closeTab(
  tx: TenantTx,
  id: TabId,
  closedAt: Date,
  closedBy: TabActor,
  closing: TabClosing,
): Promise<void> {
  const status: TabStatus = closing.status;
  await tx
    .update(tabs)
    .set({
      status,
      closedAt,
      closedByStaffMemberId: closedBy.staffMemberId,
      closedByName: closedBy.name,
      ...(closing.status === 'paid'
        ? { receiptId: closing.receiptId, paymentClientRequestId: closing.paymentClientRequestId }
        : {}),
      updatedAt: sql`now()`,
    })
    .where(eq(tabs.id, id));
}

/** The lines of a tab, in line order. */
export async function listTabLines(tx: TenantTx, tabId: TabId): Promise<TabLine[]> {
  const rows = await tx
    .select()
    .from(tabLines)
    .where(eq(tabLines.tabId, tabId))
    .orderBy(asc(tabLines.lineNumber));
  return rows.map(rowToTabLine);
}

/** The lines of several tabs at once, grouped by tab, each in line order. For the floor. */
export async function listTabLinesOfTabs(
  tx: TenantTx,
  tabIds: readonly TabId[],
): Promise<Map<TabId, TabLine[]>> {
  const byTab = new Map<TabId, TabLine[]>();
  if (tabIds.length === 0) return byTab;
  const rows = await tx
    .select()
    .from(tabLines)
    .where(inArray(tabLines.tabId, [...tabIds]))
    .orderBy(asc(tabLines.tabId), asc(tabLines.lineNumber));
  for (const row of rows) {
    const line = rowToTabLine(row);
    const list = byTab.get(line.tabId);
    if (list === undefined) byTab.set(line.tabId, [line]);
    else list.push(line);
  }
  return byTab;
}

/**
 * The tab a request with this client request id wrote lines onto, in
 * this business unit, or `null` when the request was never written.
 */
export async function findTabIdOfRequest(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<TabId | null> {
  const rows = await tx
    .select({ tabId: tabLines.tabId })
    .from(tabLines)
    .where(
      and(
        eq(tabLines.businessUnitId, businessUnitId),
        eq(tabLines.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  return rows[0]?.tabId ?? null;
}

export type TabLineInsertData = {
  articleId: ArticleId;
  /** Positive on an order, negative on a removal. */
  quantity: number;
  removesLineId: TabLineId | null;
  removalReason: string | null;
};

/**
 * Write the lines of one request onto a tab, after its last line.
 * **The caller holds the table's row**, so the line numbers taken here
 * cannot be taken by anyone else.
 */
export async function insertTabLines(
  tx: TenantTx,
  tab: Tab,
  lastLineNumber: number,
  request: { clientRequestId: string; addedAt: Date; addedBy: TabActor },
  lines: readonly TabLineInsertData[],
): Promise<void> {
  if (lines.length === 0) {
    throw new Error('insertTabLines: a request writes at least one line');
  }
  await tx.insert(tabLines).values(
    lines.map((line, index) => ({
      tenantId: tab.tenantId,
      businessUnitId: tab.businessUnitId,
      tabId: tab.id,
      lineNumber: lastLineNumber + index + 1,
      articleId: line.articleId,
      quantity: line.quantity,
      removesLineId: line.removesLineId,
      removalReason: line.removalReason,
      addedAt: request.addedAt,
      addedByStaffMemberId: request.addedBy.staffMemberId,
      addedByName: request.addedBy.name,
      clientRequestId: request.clientRequestId,
      requestPosition: index + 1,
    })),
  );
}

/**
 * A unique index that stops a racing copy of the same request: the
 * request was written by the other copy while this one ran. The
 * transaction is gone; run again and the repeat check finds it.
 */
export function isTabRequestRaceViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'tab_lines_unit_request_unique';
}
