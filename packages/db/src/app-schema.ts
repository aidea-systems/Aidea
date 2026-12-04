import { pgSchema } from 'drizzle-orm/pg-core';

// The shared schema namespace for all business tables. See ADR 0006.
// Lives in its own file (not in schema.ts) so the table files can import it
// without creating a cycle through schema.ts's table re-exports.
export const appSchema = pgSchema('app');
