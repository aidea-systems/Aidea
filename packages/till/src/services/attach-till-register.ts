import {
  type BusinessUnitId,
  type CashRegisterId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { TillRegister } from '../domain/till-register.js';
import {
  insertTillRegister,
  isTillRegisterCashRegisterUniqueViolation,
} from '../infrastructure/repositories/till-register-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

export type AttachTillRegisterInput = {
  businessUnitId: BusinessUnitId;
  cashRegisterId: CashRegisterId;
  metadata?: Record<string, unknown>;
};

/**
 * `CashRegisterNotFound` also covers a register of another legal entity
 * or another tenant. `CashRegisterAlreadyAttached` does not say where:
 * it is attached to this unit or to another one of the tenant, and a
 * deactivated attachment counts.
 */
export type AttachTillRegisterError =
  | BusinessUnitGateError
  | { kind: 'CashRegisterNotFound'; cashRegisterId: CashRegisterId }
  | { kind: 'CashRegisterInactive'; cashRegisterId: CashRegisterId }
  | { kind: 'CashRegisterAlreadyAttached'; cashRegisterId: CashRegisterId };

/**
 * Say that a business unit sells from a cash register
 * (docs/modules/till.md, "TillRegister").
 *
 * The register must exist in the unit's legal entity and be active. A
 * register serves one business unit for good: its receipts carry its
 * code, so moving it to another venue is a new register in the
 * financial core. That is why an attachment is never moved or deleted,
 * only deactivated, and why a second attachment of the same register is
 * refused even when the first is deactivated.
 *
 * Whether the register can be sold from (its premises active, a ledger
 * account linked for its cash) is checked at each sale, not here: a
 * register may be attached while its bookkeeping is still being set up.
 */
export async function attachTillRegister(
  db: Database,
  deps: Pick<TillDeps, 'businessUnits' | 'cashRegisters'>,
  input: AttachTillRegisterInput,
): Promise<Result<TillRegister, AttachTillRegisterError>> {
  try {
    type Outcome = Result<TillRegister, AttachTillRegisterError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const cashRegisterId = input.cashRegisterId;
      const cashRegister = await deps.cashRegisters.findCashRegister(tx, cashRegisterId);
      if (cashRegister === null || cashRegister.legalEntityId !== unit.value.legalEntityId) {
        return err({ kind: 'CashRegisterNotFound', cashRegisterId });
      }
      if (!cashRegister.isActive) {
        return err({ kind: 'CashRegisterInactive', cashRegisterId });
      }

      const register = await insertTillRegister(tx, {
        tenantId: ctx.tenantId,
        businessUnitId: unit.value.id,
        legalEntityId: unit.value.legalEntityId,
        cashRegisterId,
        metadata: input.metadata ?? {},
      });
      return ok(register);
    });
  } catch (e: unknown) {
    if (isTillRegisterCashRegisterUniqueViolation(e)) {
      return err({ kind: 'CashRegisterAlreadyAttached', cashRegisterId: input.cashRegisterId });
    }
    throw e;
  }
}
