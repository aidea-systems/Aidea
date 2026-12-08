import { createHash, randomUUID } from 'node:crypto';
import type {
  FiscalizationOutcome,
  FiscalizationPort,
  FiscalizationRequest,
} from '../../domain/fiscalization.js';

/**
 * The VAT rates the simulator accepts, in basis points: 0 %, 5 %, 13 %
 * and 25 %, the rates of the Croatian VAT Act. The tax authority refuses
 * a receipt with any other rate.
 *
 * NOT VERIFIED against the current law for any particular customer. VAT
 * on food service was the subject of a law proposal in April 2026; check
 * before real use (see the backlog and CLAUDE.md, TaxClass).
 */
export const SIMULATED_ALLOWED_VAT_RATES_BP: readonly number[] = [0, 500, 1300, 2500];

/** Consumption tax (porez na potrošnju) is at most 3 %. */
export const SIMULATED_MAX_CONSUMPTION_TAX_RATE_BP = 300;

/** A receipt older than this is refused. */
export const SIMULATED_MAX_RECEIPT_AGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The simulator's protective code: 32 hexadecimal characters, like a
 * real ZKI, over the same fields the real one covers. It is **not** a
 * real ZKI. A real one is the MD5 of a signature made with the
 * taxpayer's certificate, and there is no certificate here.
 */
function simulatedZki(request: FiscalizationRequest): string {
  const fields = [
    request.taxpayerOib,
    request.issuedAt.toISOString(),
    String(request.number),
    request.premisesCode,
    request.registerCode,
    request.total.amount.toString(),
  ];
  return createHash('md5').update(fields.join('|')).digest('hex');
}

/**
 * Stands in for the tax authority until a real client exists (ADR 0022,
 * decision 6). No receipt it handles has been seen by anyone: every one
 * is marked `simulated`, and whatever shows or prints it must say
 * »OVO NIJE FISKALIZIRANI RAČUN«.
 *
 * It refuses what the tax authority publishes as reasons to refuse a
 * receipt, so that a mistake in a venue's setup surfaces now and not on
 * the day a real certificate is installed:
 *
 *   - a VAT rate outside the allowed set;
 *   - consumption tax above 3 %;
 *   - an issue time in the future, or more than 30 days ago.
 *
 * The codes on a refusal are the simulator's own words, not the tax
 * authority's error numbers. The OIBs need no check: they arrive typed
 * as `Oib`, which only `parseOib` produces.
 *
 * An accepted receipt gets a JIR in the real format (a UUID). It never
 * answers `unavailable`.
 */
export function createSimulatedFiscalization(deps: { clock: () => Date }): FiscalizationPort {
  return {
    mode: 'simulated',
    async fiscalize(request): Promise<FiscalizationOutcome> {
      const zki = simulatedZki(request);
      const refuse = (code: string, message: string): FiscalizationOutcome => ({
        kind: 'rejected',
        zki,
        code,
        message,
      });

      for (const tax of request.taxes) {
        if (!SIMULATED_ALLOWED_VAT_RATES_BP.includes(tax.vatRateBp)) {
          return refuse(
            'vat_rate_not_allowed',
            `VAT rate ${tax.vatRateBp} basis points is not one of the rates in force`,
          );
        }
        if (tax.consumptionTaxRateBp > SIMULATED_MAX_CONSUMPTION_TAX_RATE_BP) {
          return refuse(
            'consumption_tax_rate_too_high',
            `Consumption tax rate ${tax.consumptionTaxRateBp} basis points is above 3 %`,
          );
        }
      }

      const now = deps.clock().getTime();
      const issued = request.issuedAt.getTime();
      if (issued > now) {
        return refuse('issued_in_the_future', 'The receipt is dated later than now');
      }
      if (now - issued > SIMULATED_MAX_RECEIPT_AGE_DAYS * DAY_MS) {
        return refuse(
          'issued_too_long_ago',
          `The receipt is more than ${SIMULATED_MAX_RECEIPT_AGE_DAYS} days old`,
        );
      }

      return { kind: 'accepted', zki, jir: randomUUID() };
    },
  };
}
