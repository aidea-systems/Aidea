import { ApiError, apiGet } from '../api/http'
import type { FloorResponse } from '../api/types'

/**
 * A restaurant's tables as table service holds them. The original's floor
 * places each table on a plan and seats parties; here a table has a label,
 * seats and, when something has been ordered and not paid, an open bill.
 */

export interface OpenTableView {
  id: string
  label: string
  area: string
  seats: number
  /** When the first round went on the bill. */
  openedAt: Date
  pieces: number
  /** What is on the bill at today's prices, tax included, in whole units. */
  total: number
}

export interface OpenTablesView {
  /** Active tables of every area. */
  tables: number
  free: number
  /** Tables with an open bill, the longest open first. */
  open: OpenTableView[]
}

/**
 * From the floor to the tables with an open bill. A bill has one currency in
 * practice; were it ever two, the first by code is shown.
 */
export function openTablesViewOf(answer: FloorResponse): OpenTablesView {
  const tables = answer.areas.flatMap((area) => area.tables.map((table) => ({ area: area.name, table })))
  const open = tables.flatMap(({ area, table }) => {
    if (table.openTab === null) return []
    const total = [...table.openTab.totals].sort((a, b) => a.currency.localeCompare(b.currency))[0]
    return [{ id: table.id, label: table.label, area, seats: table.seats, openedAt: new Date(table.openTab.openedAt), pieces: table.openTab.pieces, total: (total?.amount ?? 0) / 100 }]
  })
  return {
    tables: tables.length,
    free: tables.length - open.length,
    open: open.sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime() || a.label.localeCompare(b.label, 'hr', { numeric: true })),
  }
}

/** The tables with an open bill. null where table service is switched off. */
export async function getOpenTables(unitId: string): Promise<OpenTablesView | null> {
  try {
    return openTablesViewOf(await apiGet<FloorResponse>(`/v1/business-units/${encodeURIComponent(unitId)}/table-service/floor`))
  } catch (error) {
    if (error instanceof ApiError && error.code === 'module_not_enabled') return null
    throw error
  }
}
