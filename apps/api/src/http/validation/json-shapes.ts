import { z } from 'zod';

/**
 * Reusable Zod schema accepting any JSON-serializable value:
 *   object | array | string | number | boolean | null
 *
 * First consumer: SourceRecord's `rawPayload` body field on
 * POST /v1/source-records/manual. Future jsonb-bodied endpoints can
 * reuse this rather than each defining its own JSON schema.
 *
 * Note: Zod accepts `undefined` separately from `null` at the parser
 * level; this schema deliberately does not include `undefined` because
 * JSON has no `undefined` literal. A request body parsed via Fastify's
 * JSON parser will never produce `undefined` for a property that's
 * present — it's either missing (the property doesn't exist on the
 * object) or the literal `null`.
 */
export const jsonValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.record(z.string(), jsonValueSchema),
    z.array(jsonValueSchema),
  ]),
);
