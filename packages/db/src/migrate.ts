import { type ModuleRegistry, isModuleKey } from '@bi/core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

/**
 * One module's migrations, as the runner needs to see them (ADR 0018).
 *
 * Each module that owns tables exports one of these. The composition root
 * collects them and `orderModuleMigrations` sorts them by the module
 * registry's dependency order.
 */
export type ModuleMigrations = {
  /** The module's key, e.g. `financial` or `table-service`. */
  moduleKey: string;
  /** Absolute path of the folder with the SQL files and `meta/_journal.json`. */
  migrationsFolder: string;
  /**
   * The module's own journal table inside the `app` schema. Use
   * `journalTableFor(moduleKey)`; only `financial` carries a different,
   * historical name.
   */
  journalTable: string;
};

export type RunAllMigrationsOptions = {
  /**
   * Superuser connection string. Migrations create tables, manage RLS
   * policies and grant privileges, which need ownership semantics that
   * `app_service`'s BYPASSRLS alone doesn't cover. ADR 0010 keeps role
   * creation (scripts/bootstrap-roles.sql) separate from migrations.
   */
  databaseUrl: string;
  /**
   * Modules in dependency order: a module comes after every module its
   * tables reference. The runner applies them exactly in this order.
   */
  modules: readonly ModuleMigrations[];
  /** Called just before a module's migrations are applied. For CLI output. */
  onModuleStart?: (module: ModuleMigrations) => void;
};

/**
 * The journal table name for a module: `__drizzle_migrations_<key>`, with
 * the key's hyphens turned into underscores.
 *
 * Throws on a key that is not lower-case kebab-case; a malformed key is a
 * programming error, and the result is used as a SQL identifier.
 */
export function journalTableFor(moduleKey: string): string {
  if (!isModuleKey(moduleKey)) {
    throw new Error(`Invalid module key "${moduleKey}": expected lower-case kebab-case`);
  }
  return `__drizzle_migrations_${moduleKey.replaceAll('-', '_')}`;
}

/**
 * Sorts modules' migrations into the registry's dependency order, so a
 * module's tables are created after the tables they reference.
 *
 * Modules without tables simply have no entry. Throws when a set names a
 * module that is not registered, or when a module appears twice; both are
 * wiring mistakes in the composition root.
 */
export function orderModuleMigrations(
  registry: ModuleRegistry,
  migrations: readonly ModuleMigrations[],
): ModuleMigrations[] {
  const byKey = new Map<string, ModuleMigrations>();
  for (const set of migrations) {
    if (registry.get(set.moduleKey) === undefined) {
      throw new Error(
        `Migrations are declared for "${set.moduleKey}", which is not a registered module`,
      );
    }
    if (byKey.has(set.moduleKey)) {
      throw new Error(`Module "${set.moduleKey}" declares its migrations more than once`);
    }
    byKey.set(set.moduleKey, set);
  }

  const ordered: ModuleMigrations[] = [];
  for (const definition of registry.ordered) {
    const set = byKey.get(definition.key);
    if (set !== undefined) ordered.push(set);
  }
  return ordered;
}

/**
 * Applies every module's Drizzle migrations, one module after another, in
 * the order given.
 *
 * Why each module needs its own journal table: Drizzle's migrator applies
 * only migrations whose timestamp is newer than the latest row in the
 * journal table it is given. With one shared table, a module's migration
 * that is older than another module's latest one would be skipped without
 * an error. Two modules sharing a journal table is therefore rejected
 * before anything runs.
 *
 * Each module's pending migrations commit in their own transaction, so a
 * failure in a later module leaves earlier modules applied. Migrations
 * are forward-only; fix the failing one and run again.
 *
 * Opens a single connection and always closes it. Does not log and does
 * not read the environment; the calling CLI script does both.
 */
export async function runAllMigrations(opts: RunAllMigrationsOptions): Promise<void> {
  assertDistinct(opts.modules);

  const client = postgres(opts.databaseUrl, { max: 1, prepare: false });
  try {
    const db = drizzle(client);
    for (const module of opts.modules) {
      opts.onModuleStart?.(module);
      await migrate(db, {
        migrationsFolder: module.migrationsFolder,
        // All business tables, and every journal table, live in `app` (ADR 0006).
        migrationsSchema: 'app',
        migrationsTable: module.journalTable,
      });
    }
  } finally {
    await client.end();
  }
}

function assertDistinct(modules: readonly ModuleMigrations[]): void {
  const keys = new Set<string>();
  const tables = new Set<string>();
  for (const module of modules) {
    if (keys.has(module.moduleKey)) {
      throw new Error(`Module "${module.moduleKey}" is listed more than once`);
    }
    if (tables.has(module.journalTable)) {
      throw new Error(
        `Journal table "${module.journalTable}" is used by more than one module; each module needs its own (ADR 0018)`,
      );
    }
    keys.add(module.moduleKey);
    tables.add(module.journalTable);
  }
}
