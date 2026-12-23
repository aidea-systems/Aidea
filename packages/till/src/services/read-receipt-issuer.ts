import type { TenantTx } from '@bi/db';
import type { Receipt, ReceiptIssuer } from '../domain/receipt.js';
import type { TillDeps } from './till-deps.js';

/**
 * Who issued a receipt, as a printed receipt says it: the company's name
 * and OIB, and the business premises its register is in (till.md, "A
 * receipt as printed"; ADR 0022, "Printing a receipt").
 *
 * **Read from the financial core as it is now.** A receipt stores the
 * company's id and the premises' and the register's codes as they were
 * when it was issued; the names and the address are not stored on it.
 * So the code here is the receipt's own, and the words are today's. A
 * company renamed or premises moved since would show in a receipt read
 * again. That is accepted while fiscalization is simulated and is to be
 * closed, by storing these on the receipt, before a real one is issued.
 *
 * Read-only; runs on the caller's transaction, so RLS keeps it in the
 * caller's tenant. Reading it writes nothing and counts nothing: the
 * till has no notion of a printed copy.
 */
export async function readReceiptIssuer(
  tx: TenantTx,
  deps: Pick<TillDeps, 'legalEntities' | 'cashRegisters'>,
  receipt: Receipt,
): Promise<ReceiptIssuer> {
  const company = await deps.legalEntities.findLegalEntity(tx, receipt.legalEntityId);
  if (company === null) {
    // receipts_business_unit_in_legal_entity_fk says it exists.
    throw new Error(`readReceiptIssuer: the company of receipt ${receipt.id} is missing`);
  }
  const register = await deps.cashRegisters.findCashRegister(tx, receipt.cashRegisterId);
  if (register === null) {
    // receipts_till_register_fk and till_registers_cash_register_in_legal_entity_fk say it exists.
    throw new Error(`readReceiptIssuer: the cash register of receipt ${receipt.id} is missing`);
  }
  return {
    name: company.name,
    oib: company.oib,
    premises: {
      code: receipt.premisesCode,
      name: register.premisesName,
      address: register.premisesAddress,
    },
  };
}
