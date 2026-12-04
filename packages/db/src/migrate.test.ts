import { createModuleRegistry } from '@bi/core';
import { describe, expect, it } from 'vitest';
import {
  type ModuleMigrations,
  journalTableFor,
  orderModuleMigrations,
  runAllMigrations,
} from './migrate.js';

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

describe('orderModuleMigrations', () => {
  const registry = createModuleRegistry([
    { key: 'financial', alwaysOn: true, dependsOn: [] },
    { key: 'org', alwaysOn: true, dependsOn: ['financial'] },
    { key: 'catalog', alwaysOn: false, dependsOn: ['org'] },
    { key: 'till', alwaysOn: false, dependsOn: ['catalog', 'org', 'financial'] },
  ]);
  const set = (moduleKey: string): ModuleMigrations => ({
    moduleKey,
    migrationsFolder: `/migrations/${moduleKey}`,
    journalTable: journalTableFor(moduleKey),
  });

  it('sorts the sets into the registry order, whatever order they arrive in', () => {
    const ordered = orderModuleMigrations(registry, [set('till'), set('financial'), set('org')]);
    expect(ordered.map((m) => m.moduleKey)).toEqual(['financial', 'org', 'till']);
  });

  it('leaves out modules that declare no migrations', () => {
    const ordered = orderModuleMigrations(registry, [set('financial')]);
    expect(ordered.map((m) => m.moduleKey)).toEqual(['financial']);
  });

  it('rejects migrations for a module that is not registered', () => {
    expect(() => orderModuleMigrations(registry, [set('financial'), set('inventory')])).toThrow(
      /"inventory", which is not a registered module/,
    );
  });

  it('rejects a module that declares its migrations twice', () => {
    expect(() => orderModuleMigrations(registry, [set('org'), set('org')])).toThrow(
      /"org" declares its migrations more than once/,
    );
  });
});
