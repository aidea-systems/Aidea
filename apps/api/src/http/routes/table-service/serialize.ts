import type { Money } from '@bi/core';
import type { DiningArea, DiningTable, TabView } from '@bi/table-service';
import { bigintToSafeNumber } from '../../serialize/bigint.js';

/**
 * How table service's entities go on the wire. In a file of its own
 * because both route files use the tab's shape, and neither may import
 * the other.
 */

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function serializeDiningArea(area: DiningArea): Record<string, unknown> {
  return {
    id: area.id,
    tenantId: area.tenantId,
    businessUnitId: area.businessUnitId,
    name: area.name,
    sortOrder: area.sortOrder,
    metadata: area.metadata,
    isActive: area.isActive,
    deactivatedAt: iso(area.deactivatedAt),
    createdAt: area.createdAt.toISOString(),
    updatedAt: area.updatedAt.toISOString(),
  };
}

export function serializeDiningTable(table: DiningTable): Record<string, unknown> {
  return {
    id: table.id,
    tenantId: table.tenantId,
    businessUnitId: table.businessUnitId,
    diningAreaId: table.diningAreaId,
    label: table.label,
    seats: table.seats,
    sortOrder: table.sortOrder,
    shape: table.shape,
    // `null` for a table nobody has placed on a plan.
    position: table.position === null ? null : { x: table.position.x, y: table.position.y },
    metadata: table.metadata,
    isActive: table.isActive,
    deactivatedAt: iso(table.deactivatedAt),
    createdAt: table.createdAt.toISOString(),
    updatedAt: table.updatedAt.toISOString(),
  };
}

const total = (m: Money, field: string) => ({
  currency: m.currency,
  amount: bigintToSafeNumber(m.amount, field),
});

/**
 * A tab without its items: what the floor shows on a table. Amounts are
 * integer minor units at today's prices; they are worked out on
 * reading and stored nowhere.
 */
export function serializeTabSummary(view: TabView): Record<string, unknown> {
  const { tab } = view;
  return {
    id: tab.id,
    diningTableId: tab.diningTableId,
    status: tab.status,
    // What a payment must name: the tab as this answer shows it.
    version: tab.version,
    openedAt: tab.openedAt.toISOString(),
    openedBy: tab.openedBy,
    closedAt: iso(tab.closedAt),
    closedBy: tab.closedBy,
    receiptId: tab.receiptId,
    pieces: view.pieces,
    totals: view.totals.map((m) => total(m, 'totals')),
  };
}

/** A tab with what is on it, per article. */
export function serializeTab(view: TabView): Record<string, unknown> {
  return {
    ...serializeTabSummary(view),
    items: view.items.map((item) => ({
      articleId: item.articleId,
      articleName: item.articleName,
      quantity: item.quantity,
      currency: item.unitPrice.currency,
      unitPrice: bigintToSafeNumber(item.unitPrice.amount, 'items.unitPrice'),
      lineTotal: bigintToSafeNumber(item.lineTotal.amount, 'items.lineTotal'),
      // False when the article was taken off sale after it was ordered.
      // It is charged all the same.
      onSale: item.onSale,
    })),
  };
}
