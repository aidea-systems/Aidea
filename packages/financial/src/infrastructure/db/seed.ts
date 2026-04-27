/**
 * Development data seeder.
 *
 * Populates the local database with realistic-looking data for development
 * and demos. Run via `pnpm db:seed` after migrations.
 *
 * Keep this script idempotent - running it multiple times should not
 * create duplicate data. Use deterministic IDs (the ones from .env
 * DEV_TENANT_ID / DEV_LEGAL_ENTITY_ID) so other dev commands can
 * reference them.
 *
 * This file will be filled in as entities are added to the schema.
 */

async function main() {
  console.info('Seed script placeholder - implement alongside the first entity.');
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
