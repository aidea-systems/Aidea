import {
  type BusinessUnitId,
  type Result,
  type TillRegisterId,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  NUMBER_YEAR_MAX,
  NUMBER_YEAR_MIN,
  RECEIPT_FIRST_NUMBER_MAX,
  type RegisterYear,
} from '../domain/till-register.js';
import {
  findLastReceiptNumber,
  lockReceiptNumbering,
} from '../infrastructure/repositories/receipt-repository.js';
import {
  findTillRegisterById,
  writeRegisterYear,
} from '../infrastructure/repositories/till-register-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

export type SetRegisterFirstNumberInput = {
  businessUnitId: BusinessUnitId;
  tillRegisterId: TillRegisterId;
  year: number;
  firstNumber: number;
};

export type SetRegisterFirstNumberError =
  | BusinessUnitGateError
  | { kind: 'TillRegisterNotFound'; id: TillRegisterId }
  | { kind: 'InvalidNumberYear'; year: number }
  | { kind: 'InvalidFirstNumber'; firstNumber: number }
  | { kind: 'RegisterAlreadyIssuedInYear'; year: number; lastNumber: number };

/**
 * Set the number a register's first receipt of a calendar year will
 * carry (ADR 0022, decision 2). Without this a year starts at 1. It is
 * for a venue that changes tills during a year and must continue the
 * sequence its old till reached.
 *
 * Allowed only while the register has issued no receipt in that year:
 * afterwards the sequence exists and has no gaps, and a different first
 * number would contradict it. The check runs under the register's
 * numbering lock, the same one a sale takes, so a sale cannot slip in
 * between the check and the write.
 *
 * `year` is a calendar year (2000 to 9999); `firstNumber` is a whole
 * number from 1 to `RECEIPT_FIRST_NUMBER_MAX`. It can be set again,
 * also back to 1, until the first receipt.
 */
export async function setRegisterFirstNumber(
  db: Database,
  deps: Pick<TillDeps, 'businessUnits'>,
  input: SetRegisterFirstNumberInput,
): Promise<Result<RegisterYear, SetRegisterFirstNumberError>> {
  const { year, firstNumber } = input;
  if (!Number.isInteger(year) || year < NUMBER_YEAR_MIN || year > NUMBER_YEAR_MAX) {
    return err({ kind: 'InvalidNumberYear', year });
  }
  if (!Number.isInteger(firstNumber) || firstNumber < 1 || firstNumber > RECEIPT_FIRST_NUMBER_MAX) {
    return err({ kind: 'InvalidFirstNumber', firstNumber });
  }

  type Outcome = Result<RegisterYear, SetRegisterFirstNumberError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const register = await findTillRegisterById(tx, input.businessUnitId, input.tillRegisterId);
    if (register === null) {
      return err({ kind: 'TillRegisterNotFound', id: input.tillRegisterId });
    }

    await lockReceiptNumbering(tx, register.cashRegisterId);
    const lastNumber = await findLastReceiptNumber(tx, register.cashRegisterId, year);
    if (lastNumber !== null) {
      return err({ kind: 'RegisterAlreadyIssuedInYear', year, lastNumber });
    }

    const written = await writeRegisterYear(tx, {
      tenantId: ctx.tenantId,
      tillRegisterId: register.id,
      year,
      firstNumber,
    });
    return ok(written);
  });
}
