import {
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  err,
  isOk,
  ok,
  parseLegalEntityId,
} from '@bi/core';
import { LEDGER_SUMMARY_GRANULARITIES, type LedgerSummaryGranularity } from '@bi/financial';
import { z } from 'zod';
import { isoDateString } from './iso-date.js';

/**
 * Request validation for GET /v1/overview.
 *
 * `from`, `to` and `granularity` are all required: the overview never
 * guesses a date range, because "today" depends on a time zone the
 * server does not know.
 *
 * The range is capped so that one request cannot ask for an unbounded
 * number of periods.
 */

/** Longest range, in days, per granularity: a year of days, ten years of months. */
export const MAX_RANGE_DAYS: Record<LedgerSummaryGranularity, number> = {
  day: 366,
  month: 3660,
};

const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({
  from: isoDateString,
  to: isoDateString,
  granularity: z.enum(LEDGER_SUMMARY_GRANULARITIES),
  legalEntityId: z.string().optional(),
});

export type OverviewValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'FromAfterTo' }
  | { kind: 'RangeTooLong'; days: number; maxDays: number };

export type ParsedOverviewQuery = {
  from: Date;
  to: Date;
  granularity: LedgerSummaryGranularity;
  legalEntityId: LegalEntityId | null;
};

export function parseOverviewQuery(
  raw: unknown,
): Result<ParsedOverviewQuery, OverviewValidationError> {
  const shape = querySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  let legalEntityId: LegalEntityId | null = null;
  if (q.legalEntityId !== undefined) {
    const parsed = parseLegalEntityId(q.legalEntityId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidLegalEntityId', details: parsed.error });
    }
    legalEntityId = parsed.value;
  }

  if (q.from.getTime() > q.to.getTime()) {
    return err({ kind: 'FromAfterTo' });
  }
  // Both are UTC midnight, so the difference is a whole number of days.
  const days = Math.round((q.to.getTime() - q.from.getTime()) / DAY_MS) + 1;
  const maxDays = MAX_RANGE_DAYS[q.granularity];
  if (days > maxDays) {
    return err({ kind: 'RangeTooLong', days, maxDays });
  }

  return ok({ from: q.from, to: q.to, granularity: q.granularity, legalEntityId });
}
