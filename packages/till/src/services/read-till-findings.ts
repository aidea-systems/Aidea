import {
  type BusinessUnitId,
  type Money,
  type TillRegisterId,
  type TillShiftId,
  businessDateOf,
  sub,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import {
  countUnfiscalizedReceipts,
  listOpenTillShifts,
  listShiftsClosedWithDifference,
} from '../infrastructure/repositories/till-shift-repository.js';
import { describeTillRegisters } from './describe-till-registers.js';
import type { TillDeps } from './till-deps.js';

/** How far back a closed shift's cash difference is still a finding. */
export const CASH_DIFFERENCE_DAYS = 7;
const DAY_MS = 86_400_000;

/** A register as people name it: its cash register's name and "POSL1/1". */
export type FindingRegister = { readonly name: string; readonly code: string };

/** What of a venue's till needs attention (docs/modules/till.md, "Findings"). */
export type TillFindings = {
  /** Receipts not delivered to the tax authority yet; `null` when there are none. */
  readonly unfiscalized: { readonly count: number; readonly oldestIssuedAt: Date } | null;
  /** Shifts still open from an earlier business day. */
  readonly shiftsLeftOpen: readonly {
    readonly shiftId: TillShiftId;
    readonly register: FindingRegister;
    readonly openedAt: Date;
    /** The business day it was opened on. */
    readonly businessDate: Date;
  }[];
  /** Shifts closed in the last `CASH_DIFFERENCE_DAYS` days whose count differed. */
  readonly cashDifferences: readonly {
    readonly shiftId: TillShiftId;
    readonly register: FindingRegister;
    readonly closedAt: Date;
    /** Counted less expected: negative when the drawer was short. */
    readonly difference: Money;
  }[];
};

/**
 * What of a venue's till needs attention, for the group's exceptions
 * (docs/architecture.md, "Exceptions"). Stores nothing. `null` when the
 * unit is not in the caller's tenant. Tenant context required.
 */
export async function readTillFindings(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'businessUnits' | 'cashRegisters'>,
  businessUnitId: BusinessUnitId,
): Promise<TillFindings | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const now = deps.clock();
  const businessDate = (moment: Date) =>
    businessDateOf(moment, unit.timeZone, unit.businessDayStartHour);
  const today = businessDate(now);

  const registers = new Map(
    (await describeTillRegisters(tx, deps, businessUnitId, { includeInactive: true })).map(
      (entry) => [
        entry.register.id,
        {
          name: entry.cashRegister.name,
          code: `${entry.cashRegister.premisesCode}/${entry.cashRegister.code}`,
        },
      ],
    ),
  );
  const registerOf = (id: TillRegisterId): FindingRegister => {
    const found = registers.get(id);
    // A shift's register is a register of the venue (a foreign key says so).
    if (found === undefined) throw new Error(`readTillFindings: register ${id} is missing`);
    return found;
  };

  const pending = await countUnfiscalizedReceipts(tx, businessUnitId);
  const open = await listOpenTillShifts(tx, businessUnitId);
  const differing = await listShiftsClosedWithDifference(
    tx,
    businessUnitId,
    new Date(now.getTime() - CASH_DIFFERENCE_DAYS * DAY_MS),
  );

  return {
    unfiscalized:
      pending.count > 0 && pending.oldestIssuedAt !== null
        ? { count: pending.count, oldestIssuedAt: pending.oldestIssuedAt }
        : null,
    shiftsLeftOpen: open
      .filter((shift) => businessDate(shift.openedAt).getTime() < today.getTime())
      .map((shift) => ({
        shiftId: shift.id,
        register: registerOf(shift.tillRegisterId),
        openedAt: shift.openedAt,
        businessDate: businessDate(shift.openedAt),
      })),
    cashDifferences: differing.flatMap((shift) => {
      if (shift.closing === null) return [];
      const difference = sub(shift.closing.countedCash, shift.closing.expectedCash);
      // One shift, one currency: a difference across two is a broken row.
      if (difference.kind !== 'ok')
        throw new Error(`readTillFindings: shift ${shift.id} mixes currencies`);
      return [
        {
          shiftId: shift.id,
          register: registerOf(shift.tillRegisterId),
          closedAt: shift.closing.at,
          difference: difference.value,
        },
      ];
    }),
  };
}
