/**
 * Drizzle schema for the financial module.
 *
 * All tables live in the `app` schema. See ADR 0006.
 *
 * Entities are added incrementally - one per Claude Code session -
 * following the sequence in docs/domain-model.md. This file starts
 * empty intentionally.
 *
 * When you add an entity:
 *   1. Add its prose description to docs/domain-model.md first (if not already there)
 *   2. Define the table in a focused file like ./tables/legal-entities.ts
 *   3. Re-export from this file
 *   4. Run `pnpm db:generate` to emit a migration SQL file
 *   5. Review the generated SQL - never commit unreviewed migrations
 *   6. Run `pnpm db:migrate` locally to verify
 */

import { pgSchema } from 'drizzle-orm/pg-core';

// The shared schema namespace for all business tables.
export const appSchema = pgSchema('app');

// Tables will be re-exported from here as they're added.
// Example (once implemented):
//   export { legalEntities } from './tables/legal-entities.js';
//   export { parties } from './tables/parties.js';
