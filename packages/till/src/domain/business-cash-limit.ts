import { type Money, money } from '@bi/core';
import type { PaymentMethod } from './receipt.js';

/**
 * The most one business may pay another in cash for one receipt:
 * "do iznosa od 700,00 eura po jednom računu" (Zakon o fiskalizaciji,
 * NN 89/2025, čl. 30 st. 3 t. 1).
 */
export const BUSINESS_CASH_LIMIT: Money = money(70_000n, 'EUR');

/**
 * The limit a receipt **issued to a business** goes over when it is paid
 * as asked, or `null` when it may be paid so (ADR 0022, "A receipt with
 * a buyer"). Only the caller knows whether the receipt names a buyer;
 * a receipt to nobody in particular is never asked.
 *
 * Exactly the limit is allowed. A card is never limited. The limit is
 * in euros and has no other form, so a receipt in another currency is
 * not checked.
 */
export function cashOverBusinessLimit(total: Money, paymentMethod: PaymentMethod): Money | null {
  if (paymentMethod !== 'cash') return null;
  if (total.currency !== BUSINESS_CASH_LIMIT.currency) return null;
  return total.amount > BUSINESS_CASH_LIMIT.amount ? BUSINESS_CASH_LIMIT : null;
}
