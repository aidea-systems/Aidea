import {
  type BusinessUnitId,
  type DiningAreaId,
  type DiningTableId,
  type Result,
  err,
  isOk,
  ok,
} from '@bi/core';
import type { diningTables } from '../infrastructure/db/tables/dining-tables.js';

/**
 * Longest allowed table label. Paired with the DB CHECK
 * `dining_tables_label_check` in migration 0000 (ADR 0012).
 */
export const DINING_TABLE_LABEL_MAX_LENGTH = 20;

/**
 * Most seats a table may have. Paired with the DB CHECK
 * `dining_tables_seats_check` in migration 0000 (ADR 0012).
 */
export const DINING_TABLE_SEATS_MAX = 99;

/**
 * The outlines a floor plan draws a table with. Paired with the DB
 * CHECK `dining_tables_shape_check` in migration 0001 (ADR 0012):
 * adding one means a migration, this constant and the frontend's plan.
 */
export const DINING_TABLE_SHAPES = ['round', 'square', 'rect'] as const;
export type DiningTableShape = (typeof DINING_TABLE_SHAPES)[number];

/** The shape of a table nobody gave one. The column's default says the same. */
export const DEFAULT_DINING_TABLE_SHAPE: DiningTableShape = 'square';

export type InvalidDiningTableShapeError = { kind: 'InvalidDiningTableShape'; input: string };

/** Strict: one of `DINING_TABLE_SHAPES`, spelled exactly. */
export function parseDiningTableShape(
  input: string,
): Result<DiningTableShape, InvalidDiningTableShapeError> {
  const shape = DINING_TABLE_SHAPES.find((candidate) => candidate === input);
  return shape === undefined ? err({ kind: 'InvalidDiningTableShape', input }) : ok(shape);
}

/**
 * The far edge of a plan. Paired with the DB CHECK
 * `dining_tables_plan_position_check` in migration 0001 (ADR 0012).
 */
export const TABLE_POSITION_MAX = 100;

/**
 * Where a table's centre stands on its area's plan: whole percentages
 * of the plan's width (`x`) and height (`y`), 0 to `TABLE_POSITION_MAX`.
 * Made by `parseTablePosition` only.
 */
export type TablePosition = {
  readonly x: number;
  readonly y: number;
} & { readonly __brand: 'TablePosition' };

export type InvalidTablePositionError = {
  kind: 'InvalidTablePosition';
  /** Which coordinate is not a whole number from 0 to 100. */
  field: 'x' | 'y';
};

/** Strict: both coordinates whole numbers within the plan. Nothing is rounded or clamped. */
export function parseTablePosition(input: {
  x: number;
  y: number;
}): Result<TablePosition, InvalidTablePositionError> {
  for (const field of ['x', 'y'] as const) {
    const value = input[field];
    if (!Number.isInteger(value) || value < 0 || value > TABLE_POSITION_MAX) {
      return err({ kind: 'InvalidTablePosition', field });
    }
  }
  return ok({ x: input.x, y: input.y } as TablePosition);
}

/**
 * Domain shape of a DiningTable row: a table a guest sits at. See
 * docs/modules/table-service.md.
 *
 * `businessUnitId` is create-only. `label` is what the staff call the
 * table ("5", "T2"), stored trimmed. `seats` is a whole number from 1.
 * `position` is `null` for a table nobody has placed on a plan.
 */
export type DiningTable = {
  readonly id: DiningTableId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly diningAreaId: DiningAreaId;
  readonly label: string;
  readonly seats: number;
  readonly sortOrder: number;
  readonly shape: DiningTableShape;
  readonly position: TablePosition | null;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The fields `updateDiningTable` may change (ADR 0013). `metadata`
 * replaces wholesale. `position: null` takes the table off the plan.
 */
export type UpdatableDiningTableFields = {
  diningAreaId: DiningAreaId;
  label: string;
  seats: number;
  sortOrder: number;
  shape: DiningTableShape;
  position: TablePosition | null;
  metadata: Record<string, unknown>;
};

/** A row's shape and position, which the CHECKs of migration 0001 say are well-formed. */
function planOf(row: typeof diningTables.$inferSelect): {
  shape: DiningTableShape;
  position: TablePosition | null;
} {
  const shape = parseDiningTableShape(row.shape);
  if (!isOk(shape)) {
    throw new Error(`dining table ${row.id}: "${row.shape}" is not a shape`);
  }
  if (row.planX === null && row.planY === null) return { shape: shape.value, position: null };
  if (row.planX === null || row.planY === null) {
    throw new Error(`dining table ${row.id}: half a position`);
  }
  const position = parseTablePosition({ x: row.planX, y: row.planY });
  if (!isOk(position)) {
    throw new Error(`dining table ${row.id}: its position is off the plan`);
  }
  return { shape: shape.value, position: position.value };
}

export function rowToDiningTable(row: typeof diningTables.$inferSelect): DiningTable {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    diningAreaId: row.diningAreaId,
    label: row.label,
    seats: row.seats,
    sortOrder: row.sortOrder,
    ...planOf(row),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
