import type { BusinessUnitId, DiningTableId, Result } from '@bi/core';
import { err, ok } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { DiningArea } from '../domain/dining-area.js';
import type { DiningTable } from '../domain/dining-table.js';
import { type TabView, buildTabView } from '../domain/tab.js';
import { listActiveDiningAreas } from '../infrastructure/repositories/dining-area-repository.js';
import {
  findDiningTableById,
  listActiveDiningTables,
} from '../infrastructure/repositories/dining-table-repository.js';
import {
  findOpenTabOfTable,
  listOpenTabs,
  listTabLinesOfTabs,
} from '../infrastructure/repositories/tab-repository.js';
import { type DiningTableNotFoundError, articlesOfLines, viewOfTab } from './tab-steps.js';
import type { TableServiceDeps } from './table-service-deps.js';

/** A table on the floor, with its open tab if it is being served. */
export type FloorTable = {
  readonly table: DiningTable;
  readonly openTab: TabView | null;
};

/** An area of the floor with its tables, in the order a screen shows them. */
export type FloorArea = {
  readonly area: DiningArea;
  readonly tables: readonly FloorTable[];
};

/**
 * What a venue's staff choose a table from (docs/modules/
 * table-service.md, "The floor"): the active areas, each with its
 * active tables, each table with its open tab at today's prices.
 */
export type Floor = {
  readonly areas: readonly FloorArea[];
};

/**
 * Read the floor of a business unit. Stores nothing. A fixed number of
 * queries however many tables are open.
 *
 * Whether the unit exists is the caller's to know (the API guard has
 * asked); a unit with no areas has an empty floor.
 */
export async function readFloor(
  tx: TenantTx,
  deps: Pick<TableServiceDeps, 'articles'>,
  businessUnitId: BusinessUnitId,
): Promise<Floor> {
  const areas = await listActiveDiningAreas(tx, businessUnitId);
  const tables = await listActiveDiningTables(tx, businessUnitId);
  const openTabs = await listOpenTabs(tx, businessUnitId);
  const linesByTab = await listTabLinesOfTabs(
    tx,
    openTabs.map((tab) => tab.id),
  );
  const articles = await articlesOfLines(tx, deps, businessUnitId, [...linesByTab.values()].flat());

  const tabOfTable = new Map<DiningTableId, TabView>();
  for (const tab of openTabs) {
    tabOfTable.set(tab.diningTableId, buildTabView(tab, linesByTab.get(tab.id) ?? [], articles));
  }

  return {
    areas: areas.map((area) => ({
      area,
      tables: tables
        .filter((table) => table.diningAreaId === area.id)
        .map((table) => ({ table, openTab: tabOfTable.get(table.id) ?? null })),
    })),
  };
}

/**
 * The open tab of one table with what is on it, or `null` when the
 * table is free. The table must be of this business unit; it may be
 * inactive.
 */
export async function readTableTab(
  tx: TenantTx,
  deps: Pick<TableServiceDeps, 'articles'>,
  businessUnitId: BusinessUnitId,
  diningTableId: DiningTableId,
): Promise<Result<TabView | null, DiningTableNotFoundError>> {
  const table = await findDiningTableById(tx, businessUnitId, diningTableId);
  if (table === null) return err({ kind: 'DiningTableNotFound', id: diningTableId });
  const tab = await findOpenTabOfTable(tx, table.id);
  return ok(tab === null ? null : await viewOfTab(tx, deps, tab));
}
