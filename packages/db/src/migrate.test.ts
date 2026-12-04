import { describe, expect, it } from 'vitest';
import { journalTableFor, runAllMigrations } from './migrate.js';

describe('journalTableFor', () => {
  it('prefixes the module key', () => {
    expect(journalTableFor('org')).toBe('__drizzle_migrations_org');
  });

  it('turns hyphens into underscores', () => {
    expect(journalTableFor('table-service')).toBe('__drizzle_migrations_table_service');
  });

  it.each(['', 'Org', 'table_service', '-org', 'org-', 'org--x', '1org', 'org;drop'])(
    'rejects the malformed key %j',
    (key) => {
      expect(() => journalTableFor(key)).toThrow(/Invalid module key/);
    },
  );
});

describe('runAllMigrations — validation before connecting', () => {
  // An unroutable URL: these cases must fail on validation, never on a
  // connection attempt.
  const databaseUrl = 'postgresql://nobody:nothing@127.0.0.1:1/none';

  it('rejects a module listed twice', async () => {
    await expect(
      runAllMigrations({
        databaseUrl,
        modules: [
          { moduleKey: 'org', migrationsFolder: '/a', journalTable: '__drizzle_migrations_org' },
          { moduleKey: 'org', migrationsFolder: '/b', journalTable: '__drizzle_migrations_org2' },
        ],
      }),
    ).rejects.toThrow(/listed more than once/);
  });

  it('rejects two modules sharing a journal table', async () => {
    await expect(
      runAllMigrations({
        databaseUrl,
        modules: [
          { moduleKey: 'org', migrationsFolder: '/a', journalTable: '__drizzle_migrations' },
          { moduleKey: 'till', migrationsFolder: '/b', journalTable: '__drizzle_migrations' },
        ],
      }),
    ).rejects.toThrow(/used by more than one module/);
  });
});
