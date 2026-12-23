import {
  type AccountId,
  type BasisPoints,
  type Result,
  type TaxClassId,
  err,
  isModuleKey,
  isOk,
  isValidUuid,
  ok,
  parseBasisPoints,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { TaxClassSummary } from '@bi/financial-api';
import {
  type IssueDocumentError,
  type IssueDocumentInTxInput,
  RECEIPT_BUYER_ADDRESS_MAX_LENGTH,
  RECEIPT_BUYER_NAME_MAX_LENGTH,
} from '@bi/till-api';
import { RECEIPT_LINE_QUANTITY_MAX } from '../domain/receipt.js';
import { type LineToIssue, completeSale, openSale } from './issue-receipt.js';
import type { IssuedInTx } from './issuing-steps.js';
import type { TillDeps } from './till-deps.js';

/** Longest description of a line. Paired with the DB CHECK `receipt_lines_article_name_check`. */
const LINE_DESCRIPTION_MAX_LENGTH = 120;

/** A pass-through amount carries no tax: both its rates are zero. */
function noRate(): BasisPoints {
  const zero = parseBasisPoints(0);
  if (!isOk(zero)) throw new Error('issueDocumentInTx: zero is a rate');
  return zero.value;
}

/**
 * Issue a receipt for another module's document (docs/modules/till.md,
 * "A receipt for another module's document"; ADR 0022, section of that
 * name), in the caller's transaction.
 *
 * It is a sale in every way but where its lines come from: the same
 * staff session with an OIB, the same register and open shift, the same
 * number under the lock, ledger entry and rows (`openSale` and
 * `completeSale`, which a sale over the counter runs too). Only step 4
 * differs. The lines are given by the module; the till reads the rates
 * of each tax class and checks each account a pass-through amount is
 * owed to.
 *
 * A tax class may be inactive: what a guest has had is charged, as with
 * an article off sale on a tab (ADR 0023, decision 4).
 *
 * The document may be in a business's name (`buyer`; ADR 0022, "A
 * receipt with a buyer"): the receipt then carries its name, address
 * and OIB, the OIB goes to the tax authority with it, and cash above
 * what one business may pay another is refused.
 *
 * A malformed line (a description that is empty or too long, a quantity
 * out of range, a negative amount), a `sourceModule` that is no module
 * key, a `sourceId` or `clientRequestId` that is no UUID, and a buyer
 * whose name or address is empty, untrimmed or too long are bugs of the
 * calling module, not something its user can cause: they throw.
 */
export async function issueDocumentInTx(
  tx: TenantTx,
  deps: Omit<TillDeps, 'articles' | 'legalEntities'>,
  input: IssueDocumentInTxInput,
): Promise<Result<IssuedInTx, IssueDocumentError>> {
  if (!isModuleKey(input.sourceModule) || !isValidUuid(input.sourceId)) {
    throw new Error('issueDocumentInTx: the document must be named by a module key and a UUID');
  }
  for (const [index, line] of input.lines.entries()) {
    const amount = line.kind === 'sale' ? line.unitPrice : line.unitAmount;
    const q = line.quantity;
    if (
      line.description.length < 1 ||
      line.description.length > LINE_DESCRIPTION_MAX_LENGTH ||
      !Number.isInteger(q) ||
      q < 1 ||
      q > RECEIPT_LINE_QUANTITY_MAX ||
      amount.amount < 0n
    ) {
      throw new Error(`issueDocumentInTx: line ${index + 1} is malformed`);
    }
  }

  const buyer = input.buyer ?? null;
  if (buyer !== null) {
    const wellFormed = (text: string, max: number) =>
      text.length >= 1 && text.length <= max && text === text.trim();
    if (
      !wellFormed(buyer.name, RECEIPT_BUYER_NAME_MAX_LENGTH) ||
      !wellFormed(buyer.address, RECEIPT_BUYER_ADDRESS_MAX_LENGTH)
    ) {
      // Neither is put into the message: a buyer can be a person.
      throw new Error('issueDocumentInTx: the buyer is malformed');
    }
  }

  const opened = await openSale(tx, deps, input);
  if (!isOk(opened)) return err(opened.error);
  if (opened.value.kind === 'repeat') {
    return ok({ details: opened.value.details, repeated: true });
  }
  const { sale } = opened.value;
  const { unit, currency } = sale;

  // 4. What: the module's lines, with the rates and accounts read here.
  if (input.lines.length === 0) {
    return err({ kind: 'NoLines' });
  }
  const taxClasses = new Map<TaxClassId, TaxClassSummary>();
  const checkedAccounts = new Set<AccountId>();
  const lines: LineToIssue[] = [];
  for (const [index, line] of input.lines.entries()) {
    const lineNumber = index + 1;
    const amount = line.kind === 'sale' ? line.unitPrice : line.unitAmount;
    if (amount.currency !== currency) {
      return err({
        kind: 'LineCurrencyMismatch',
        lineNumber,
        lineCurrency: amount.currency,
        registerCurrency: currency,
      });
    }

    if (line.kind === 'sale') {
      let taxClass = taxClasses.get(line.taxClassId);
      if (taxClass === undefined) {
        const found = await deps.taxClasses.findTaxClass(tx, line.taxClassId);
        if (found === null || found.legalEntityId !== unit.legalEntityId) {
          return err({ kind: 'TaxClassNotFound', lineNumber, taxClassId: line.taxClassId });
        }
        taxClasses.set(found.id, found);
        taxClass = found;
      }
      lines.push({
        lineNumber,
        articleId: null,
        articleName: line.description,
        articleGroupName: line.groupName ?? null,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        taxClassId: taxClass.id,
        vatRateBp: taxClass.vatRateBp,
        consumptionTaxRateBp: taxClass.consumptionTaxRateBp,
        passThroughAccountId: null,
      });
      continue;
    }

    // An amount owed on to someone else must land in a liability, or it
    // would show as the venue's revenue or vanish into an asset.
    if (!checkedAccounts.has(line.accountId)) {
      const account = await deps.accounts.findAccount(tx, line.accountId);
      const refuse = (reason: 'not_found' | 'inactive' | 'not_postable' | 'not_a_liability') =>
        err({
          kind: 'PassThroughAccountNotUsable' as const,
          lineNumber,
          accountId: line.accountId,
          reason,
        });
      if (account === null || account.legalEntityId !== unit.legalEntityId) {
        return refuse('not_found');
      }
      if (!account.isActive) return refuse('inactive');
      if (!account.isPostable) return refuse('not_postable');
      if (account.accountType !== 'liability') return refuse('not_a_liability');
      checkedAccounts.add(line.accountId);
    }
    const none = noRate();
    lines.push({
      lineNumber,
      articleId: null,
      articleName: line.description,
      articleGroupName: null,
      quantity: line.quantity,
      unitPrice: line.unitAmount,
      taxClassId: null,
      vatRateBp: none,
      consumptionTaxRateBp: none,
      passThroughAccountId: line.accountId,
    });
  }

  return completeSale(tx, deps, sale, {
    paymentMethod: input.paymentMethod,
    clientRequestId: input.clientRequestId,
    lines,
    source: { module: input.sourceModule, id: input.sourceId },
    buyer,
  });
}
