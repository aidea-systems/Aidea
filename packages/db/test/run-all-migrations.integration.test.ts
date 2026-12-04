import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ModuleMigrations, journalTableFor, runAllMigrations } from '../src/index.js';

/**
 * Runs the real migrator against a scratch database that this file creates
 * and drops, so nothing here touches the development schema.
 *
 * The fixtures under ./fixtures/migrations model the situation ADR 0018 is
 * about: module `beta` depends on module `alpha`, but beta's migration
 * carries an OLDER timestamp than alpha's. With one shared journal table
 * Drizzle would skip beta without an error. The tests run in order and
 * build on each other's state.
 *
 * Requires DATABASE_URL (the superuser connection), like every other
 * integration suite: `set -a; source .env; set +a; pnpm test`.
 */

const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/migrations/${name}`, import.meta.url));

const alpha: ModuleMigrations = {
  moduleKey: 'alpha',
  migrationsFolder: fixture('alpha'),
  journalTable: journalTableFor('alpha'),
};
// The same module after a second migration has been added to it.
const alphaNext: ModuleMigrations = { ...alpha, migrationsFolder: fixture('alpha-next') };
const beta: ModuleMigrations = {
  moduleKey: 'beta',
  migrationsFolder: fixture('beta'),
  journalTable: journalTableFor('beta'),
};
const broken: ModuleMigrations = {
  moduleKey: 'broken',
  migrationsFolder: fixture('broken'),
  journalTable: journalTableFor('broken'),
};

// Digits only, so it is safe to splice into the DDL below.
const scratchName = `mig_test_${process.pid}_${Date.now()}`;
let scratchUrl = '';
let admin: postgres.Sql | undefined;
let scratch: postgres.Sql | undefined;

function scratchDb(): postgres.Sql {
  if (!scratch) throw new Error('scratch database is not connected');
  return scratch;
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await scratchDb()`
    select 1 from information_schema.tables
    where table_schema = 'app' and table_name = ${name}
  `;
  return rows.length === 1;
}

async function journalRowCount(table: string): Promise<number> {
  const sql = scratchDb();
  const rows = await sql`select count(*)::int as n from app.${sql(table)}`;
  return Number(rows[0]?.n);
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      'Integration tests require DATABASE_URL. Run `pnpm supabase:start`, source .env, then re-run.',
    );
  }
  admin = postgres(databaseUrl, { max: 1, prepare: false });
  await admin.unsafe(`create database ${scratchName}`);

  const url = new URL(databaseUrl);
  url.pathname = `/${scratchName}`;
  scratchUrl = url.toString();
  scratch = postgres(scratchUrl, { max: 1, prepare: false });
});

afterAll(async () => {
  await scratch?.end();
  await admin?.unsafe(`drop database if exists ${scratchName} with (force)`);
  await admin?.end();
});

describe('runAllMigrations', () => {
  it('applies a dependent module whose migration is older than its dependency', async () => {
    await runAllMigrations({ databaseUrl: scratchUrl, modules: [alpha, beta] });

    expect(await tableExists('_mig_test_alpha')).toBe(true);
    expect(await tableExists('_mig_test_beta')).toBe(true);
  });

  it('keeps one journal table per module and no shared one', async () => {
    expect(await journalRowCount(alpha.journalTable)).toBe(1);
    expect(await journalRowCount(beta.journalTable)).toBe(1);
    expect(await tableExists('__drizzle_migrations')).toBe(false);
  });

  it('does nothing on a second run, and announces modules in the order given', async () => {
    const announced: string[] = [];
    await runAllMigrations({
      databaseUrl: scratchUrl,
      modules: [alpha, beta],
      onModuleStart: (m) => announced.push(m.moduleKey),
    });

    expect(announced).toEqual(['alpha', 'beta']);
    expect(await journalRowCount(alpha.journalTable)).toBe(1);
    expect(await journalRowCount(beta.journalTable)).toBe(1);
  });

  it('applies a migration added to one module without touching the other', async () => {
    await runAllMigrations({ databaseUrl: scratchUrl, modules: [alphaNext, beta] });

    expect(await tableExists('_mig_test_alpha_more')).toBe(true);
    expect(await journalRowCount(alpha.journalTable)).toBe(2);
    expect(await journalRowCount(beta.journalTable)).toBe(1);
  });

  it('leaves earlier modules applied when a later module fails', async () => {
    await expect(
      runAllMigrations({ databaseUrl: scratchUrl, modules: [alphaNext, beta, broken] }),
    ).rejects.toThrow();

    expect(await tableExists('_mig_test_alpha_more')).toBe(true);
    expect(await tableExists('_mig_test_beta')).toBe(true);
    // The failing module's migration rolled back: no table, nothing journalled.
    expect(await tableExists('_mig_test_broken')).toBe(false);
    expect(await journalRowCount(broken.journalTable)).toBe(0);
  });
});
