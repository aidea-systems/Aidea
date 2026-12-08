import type { BusinessUnitId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { CashRegisterSummary } from '@bi/financial-api';
import type { RegisterYear, TillRegister } from '../domain/till-register.js';
import {
  listRegisterYearsOfUnit,
  listTillRegisters,
} from '../infrastructure/repositories/till-register-repository.js';
import type { TillDeps } from './till-deps.js';

/**
 * A till register as a screen needs it: the attachment, the cash
 * register behind it (code, name, premises, whether it can take cash),
 * and the first numbers set for its years.
 */
export type TillRegisterDetails = {
  readonly register: TillRegister;
  readonly cashRegister: CashRegisterSummary;
  readonly years: readonly RegisterYear[];
};

/**
 * The registers of one business unit with their details, oldest first.
 * Inactive attachments are left out unless asked for. Read-only; runs
 * on the caller's transaction.
 */
export async function describeTillRegisters(
  tx: TenantTx,
  deps: Pick<TillDeps, 'cashRegisters'>,
  businessUnitId: BusinessUnitId,
  options: { includeInactive: boolean },
): Promise<TillRegisterDetails[]> {
  const registers = await listTillRegisters(tx, businessUnitId, options);
  const years = await listRegisterYearsOfUnit(tx, businessUnitId);

  const described: TillRegisterDetails[] = [];
  for (const register of registers) {
    const cashRegister = await deps.cashRegisters.findCashRegister(tx, register.cashRegisterId);
    if (cashRegister === null) {
      // till_registers_cash_register_in_legal_entity_fk says it exists.
      throw new Error(`describeTillRegisters: cash register of ${register.id} is missing`);
    }
    described.push({
      register,
      cashRegister,
      years: years.filter((y) => y.tillRegisterId === register.id),
    });
  }
  return described;
}
