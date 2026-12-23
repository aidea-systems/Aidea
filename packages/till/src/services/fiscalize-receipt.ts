import { type BusinessUnitId, type ReceiptId, type Result, err, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { FiscalizationOutcome } from '../domain/fiscalization.js';
import type { ReceiptWithDetails } from '../domain/receipt.js';
import {
  findReceiptById,
  recordFiscalizationFailure,
  recordFiscalized,
} from '../infrastructure/repositories/receipt-repository.js';
import type { TillDeps } from './till-deps.js';

export type FiscalizeReceiptError = { kind: 'ReceiptNotFound'; id: ReceiptId };

/** A stored error message is for a person to read, not a log. */
const MESSAGE_MAX_LENGTH = 500;

/**
 * Send a receipt to fiscalization and record what came back
 * (docs/modules/till.md, "Fiscalization"; ADR 0022, decision 6).
 *
 * Three steps, on purpose not one transaction:
 *
 *   1. read the receipt and the issuing company's OIB;
 *   2. call the fiscalization port, with no transaction open, because
 *      it is a call to another system and may take as long as it likes;
 *   3. record the outcome on the receipt's fiscal record.
 *
 * A receipt that is already fiscalized is returned as it is; the port
 * is not called. An accepted receipt becomes `fiscalized` with its ZKI
 * and JIR. Anything else leaves it `pending` with the attempt counted
 * and the reason in `fiscalLastError`; a port that throws is recorded
 * as `unavailable`. The sale is never undone.
 *
 * Every attempt after the first is marked as a late delivery.
 *
 * Returns the receipt as it is afterwards. Tenant context required.
 */
export async function fiscalizeReceipt(
  db: Database,
  deps: Pick<TillDeps, 'clock' | 'legalEntities' | 'fiscalization'>,
  businessUnitId: BusinessUnitId,
  id: ReceiptId,
): Promise<Result<ReceiptWithDetails, FiscalizeReceiptError>> {
  const loaded = await withTenantTx(db, async (tx) => {
    const details = await findReceiptById(tx, businessUnitId, id);
    if (details === null) return null;
    if (details.receipt.fiscalStatus === 'fiscalized') {
      return { details, taxpayerOib: null };
    }
    const legalEntity = await deps.legalEntities.findLegalEntity(tx, details.receipt.legalEntityId);
    if (legalEntity === null) {
      // receipts_business_unit_in_legal_entity_fk says it exists.
      throw new Error(`fiscalizeReceipt: legal entity of receipt ${id} is missing`);
    }
    return { details, taxpayerOib: legalEntity.oib };
  });
  if (loaded === null) {
    return err({ kind: 'ReceiptNotFound', id });
  }
  if (loaded.taxpayerOib === null) {
    return ok(loaded.details);
  }

  const { receipt, taxes } = loaded.details;
  let outcome: FiscalizationOutcome;
  try {
    outcome = await deps.fiscalization.fiscalize({
      receiptId: receipt.id,
      taxpayerOib: loaded.taxpayerOib,
      operatorOib: receipt.operatorOib,
      issuedAt: receipt.issuedAt,
      number: receipt.number,
      premisesCode: receipt.premisesCode,
      registerCode: receipt.registerCode,
      paymentMethod: receipt.paymentMethod,
      recipientOib: receipt.buyer?.oib ?? null,
      total: receipt.total,
      taxes,
      passThrough: receipt.totalPassThrough,
      lateDelivery: receipt.fiscalAttempts > 0,
    });
  } catch (e: unknown) {
    outcome = {
      kind: 'unavailable',
      zki: null,
      message: e instanceof Error ? e.message : 'The fiscalization port failed',
    };
  }

  const at = deps.clock();
  const refreshed = await withTenantTx(db, async (tx) => {
    if (outcome.kind === 'accepted') {
      await recordFiscalized(tx, id, {
        mode: deps.fiscalization.mode,
        zki: outcome.zki,
        jir: outcome.jir,
        fiscalizedAt: at,
      });
    } else {
      await recordFiscalizationFailure(tx, id, {
        zki: outcome.zki,
        error: {
          kind: outcome.kind,
          code: outcome.kind === 'rejected' ? outcome.code : 'unavailable',
          message: outcome.message.slice(0, MESSAGE_MAX_LENGTH),
          at: at.toISOString(),
        },
      });
    }
    return findReceiptById(tx, businessUnitId, id);
  });
  if (refreshed === null) {
    throw new Error(`fiscalizeReceipt: receipt ${id} disappeared`);
  }
  return ok(refreshed);
}
