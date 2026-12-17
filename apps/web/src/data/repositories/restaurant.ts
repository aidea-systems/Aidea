import { ApiError, apiGet } from '../api/http'
import type { FloorResponse, TableTabResponse } from '../api/types'

/**
 * A restaurant's floor as table service holds it. The original's floor seats
 * parties, holds tables for reservations and marks them to be reset; none of
 * that is recorded here. A table has a place on its area's plan and, when
 * something has been ordered and not paid, an open bill. So a table is free or
 * occupied, and what the screens show of an occupied one is its bill.
 */

export type TableStatusView = 'free' | 'occupied'

export interface FloorTableView {
  id: string
  areaId: string
  label: string
  seats: number
  shape: 'round' | 'square' | 'rect'
  /** Centre of the table on its area's plan, in percent. */
  x: number
  y: number
  status: TableStatusView
  /** The open bill of an occupied table. */
  bill?: {
    /** When the first round went on it. */
    openedAt: Date
    pieces: number
    /** At today's prices, tax included, in whole units. */
    total: number
  }
}

export interface FloorPlanView {
  areas: { id: string; name: string }[]
  tables: FloorTableView[]
  free: number
  /** Tables with a bill open. */
  open: number
  /** What the open bills add up to, tax included, in whole units. */
  onBills: number
  /** The table whose bill has been open the longest. */
  longestOpen: { label: string; openedAt: Date } | null
}

const MINOR_UNITS = 100

/** A bill has one currency in practice; were it ever two, the first by code is shown. */
const totalOf = (totals: { currency: string; amount: number }[]): number => ([...totals].sort((a, b) => a.currency.localeCompare(b.currency))[0]?.amount ?? 0) / MINOR_UNITS

/**
 * Places for the tables of an area that has not been arranged: rows of up to
 * six, spread over the plan, in the order the tables are listed.
 */
export function rowsLayout(count: number): { x: number; y: number }[] {
  const columns = count <= 4 ? Math.max(count, 1) : count <= 10 ? 5 : 6
  const rows = Math.ceil(count / columns)
  return Array.from({ length: count }, (_, index) => ({
    x: Math.round(((index % columns) + 0.5) * (100 / columns)),
    y: Math.round((Math.floor(index / columns) + 0.5) * (100 / rows)),
  }))
}

/**
 * From the floor to the plan a screen draws. An area whose tables all have a
 * place is drawn as placed; an area with any table nobody has placed is laid
 * out whole in rows, so that a table never lands on top of another.
 */
export function floorPlanViewOf(answer: FloorResponse): FloorPlanView {
  const tables = answer.areas.flatMap((area) => {
    const arranged = area.tables.every((table) => table.position !== null)
    const rows = arranged ? [] : rowsLayout(area.tables.length)
    return area.tables.map((table, index): FloorTableView => {
      const place = (arranged ? table.position : rows[index]) ?? { x: 50, y: 50 }
      return {
        id: table.id,
        areaId: area.id,
        label: table.label,
        seats: table.seats,
        shape: table.shape,
        x: place.x,
        y: place.y,
        status: table.openTab ? 'occupied' : 'free',
        ...(table.openTab ? { bill: { openedAt: new Date(table.openTab.openedAt), pieces: table.openTab.pieces, total: totalOf(table.openTab.totals) } } : {}),
      }
    })
  })
  const occupied = tables.flatMap((table) => (table.bill ? [{ label: table.label, bill: table.bill }] : []))
  const oldest = [...occupied].sort((a, b) => a.bill.openedAt.getTime() - b.bill.openedAt.getTime() || a.label.localeCompare(b.label, 'hr', { numeric: true }))[0]
  return {
    areas: answer.areas.map((area) => ({ id: area.id, name: area.name })),
    tables,
    free: tables.length - occupied.length,
    open: occupied.length,
    onBills: occupied.reduce((sum, table) => sum + Math.round(table.bill.total * MINOR_UNITS), 0) / MINOR_UNITS,
    longestOpen: oldest ? { label: oldest.label, openedAt: oldest.bill.openedAt } : null,
  }
}

/** The floor plan with which tables have a bill open. null where table service is switched off. */
export async function getFloorPlan(unitId: string): Promise<FloorPlanView | null> {
  try {
    return floorPlanViewOf(await apiGet<FloorResponse>(`/v1/business-units/${encodeURIComponent(unitId)}/table-service/floor`))
  } catch (error) {
    if (error instanceof ApiError && error.code === 'module_not_enabled') return null
    throw error
  }
}

export interface TableBillView {
  openedAt: Date
  pieces: number
  /** At today's prices, tax included, in whole units. */
  total: number
  items: { articleId: string; name: string; quantity: number; lineTotal: number; onSale: boolean }[]
}

/** What is on a table's open bill, article by article. null for a free table. */
export function tableBillViewOf(answer: TableTabResponse): TableBillView | null {
  const tab = answer.tab
  if (tab === null) return null
  return {
    openedAt: new Date(tab.openedAt),
    pieces: tab.pieces,
    total: totalOf(tab.totals),
    items: tab.items.map((item) => ({ articleId: item.articleId, name: item.articleName, quantity: item.quantity, lineTotal: item.lineTotal / MINOR_UNITS, onSale: item.onSale })),
  }
}

/** The open bill of one table, read from the server each time. */
export async function getTableBill(unitId: string, tableId: string): Promise<TableBillView | null> {
  return tableBillViewOf(await apiGet<TableTabResponse>(`/v1/business-units/${encodeURIComponent(unitId)}/table-service/tables/${encodeURIComponent(tableId)}/tab`))
}
