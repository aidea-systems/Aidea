import type { LegalEntityId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { PeriodNotOpenError } from '@bi/financial-api';
import { lockPeriodsCoveringDate } from '../infrastructure/repositories/period-repository.js';

/**
 * The Period rule shared by `postTransaction` and `reverseTransaction`:
 * the effective date must not fall inside a closed or locked Period of
 * the legal entity. Returns the error to report, or `null` when the
 * posting may go ahead.
 *
 * Every Period covering the date counts (its month, quarter and year),
 * not only the most specific one, so a month created inside an already
 * closed quarter does not reopen that quarter. When several are not
 * open, the most specific is reported.
 *
 * A date that no Period covers is allowed. Periods exist to stop
 * changes to months that are finished; a sale must never be refused
 * because nobody created next month's Period.
 *
 * Side effect: the covering Periods stay locked `FOR SHARE` until the
 * caller's transaction ends, so a Period cannot be closed underneath a
 * posting that has passed this check. See `lockPeriodsCoveringDate`.
 */
export async function checkPostingPeriod(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  effectiveDate: Date,
): Promise<PeriodNotOpenError | null> {
  const covering = await lockPeriodsCoveringDate(tx, legalEntityId, effectiveDate);
  for (const period of covering) {
    if (period.status !== 'open') {
      return {
        kind: 'PeriodNotOpen',
        periodId: period.id,
        status: period.status,
        effectiveDate,
      };
    }
  }
  return null;
}
