import type { BusinessPremisesCode, CashRegisterCode, Money, Oib, ReceiptId } from '@bi/core';
import type { FiscalMode, PaymentMethod, ReceiptTax } from './receipt.js';

/**
 * What is sent about a receipt. It mirrors the tax authority's receipt
 * message (Pravilnik o fiskalizaciji računa u krajnjoj potrošnji,
 * Privitak 1): who, when, which number, how it was paid, the total, and
 * the taxes per rate. The message has no lines, and neither has this.
 */
export type FiscalizationRequest = {
  readonly receiptId: ReceiptId;
  /** The OIB of the company that issued the receipt. */
  readonly taxpayerOib: Oib;
  /** The OIB of the person who rang it up. */
  readonly operatorOib: Oib;
  readonly issuedAt: Date;
  readonly number: number;
  readonly premisesCode: BusinessPremisesCode;
  readonly registerCode: CashRegisterCode;
  readonly paymentMethod: PaymentMethod;
  /**
   * The OIB of the business the receipt was issued to, or null for a
   * receipt to nobody in particular. Sent beside the receipt's other
   * elements when a business pays by cash or card and takes a receipt
   * in place of an e-invoice (Zakon o fiskalizaciji, čl. 15 st. 6;
   * ADR 0022, "A receipt with a buyer"). It can be a person's OIB.
   */
  readonly recipientOib: Oib | null;
  readonly total: Money;
  readonly taxes: readonly ReceiptTax[];
  /**
   * What on the receipt is neither revenue nor a base for VAT, a hotel
   * guest's tourist tax for one. In `total`, in no entry of `taxes`.
   * Zero on a sale over the counter.
   *
   * **Which element of the tax authority's message carries it is not
   * verified** (ADR 0022, "Receipts for another module's document").
   * A real client must settle that against Privitak 1 before it sends
   * one.
   */
  readonly passThrough: Money;
  /**
   * True when an earlier attempt did not get through, so the receipt is
   * delivered late. The law allows two working days.
   */
  readonly lateDelivery: boolean;
};

/**
 * What came back.
 *
 *   - `accepted`: the receipt has its JIR.
 *   - `rejected`: it was refused for what it contains. Sending it again
 *     unchanged will be refused again; someone has to look.
 *   - `unavailable`: no answer. Send it again later.
 *
 * `zki` is the issuer's protective code, computed before sending; a
 * failed attempt may still have produced one, and the receipt keeps it.
 */
export type FiscalizationOutcome =
  | { readonly kind: 'accepted'; readonly zki: string; readonly jir: string }
  | {
      readonly kind: 'rejected';
      readonly zki: string | null;
      readonly code: string;
      readonly message: string;
    }
  | { readonly kind: 'unavailable'; readonly zki: string | null; readonly message: string };

/**
 * The fiscalization port (ADR 0017): the one thing the till needs from
 * whatever stands between it and the tax authority. An implementation
 * is chosen by explicit configuration at the composition root; there is
 * no fallback from one to another (ADR 0022, decision 6).
 *
 * `mode` is recorded on every receipt the implementation handles.
 *
 * `fiscalize` is called after the receipt is committed and outside any
 * database transaction. It should report a failure as an outcome; if it
 * throws, the till records `unavailable`.
 */
export type FiscalizationPort = {
  readonly mode: FiscalMode;
  fiscalize(request: FiscalizationRequest): Promise<FiscalizationOutcome>;
};
