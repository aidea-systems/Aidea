import { z } from 'zod';

/**
 * `YYYY-MM-DD` calendar date on the wire, parsed to a JS `Date` at UTC
 * midnight. That is the form every calendar-date column expects: it
 * round-trips through Drizzle's `date(..., { mode: 'date' })` driver
 * back to the same day.
 *
 * Month lengths and leap days are checked (Feb 30 fails) by formatting
 * the constructed Date again and comparing with the input.
 *
 * Shared by every endpoint that takes a calendar date.
 */
export const isoDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u, 'date must be YYYY-MM-DD')
  .transform((s, ctx) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
      ctx.addIssue({ code: 'custom', message: `invalid calendar date: ${s}` });
      return z.NEVER;
    }
    return d;
  });
