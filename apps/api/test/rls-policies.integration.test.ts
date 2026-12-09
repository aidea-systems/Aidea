import { type Database, getUserModeDb, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { TEST_FIXTURE_TABLE } from './helpers/rls-fixture.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Guards the RLS policy shape across every module at once. This lives in
 * apps/api because the composition root is the one place whose database
 * has every module's migrations applied.
 *
 * Background: a policy that casts current_setting(name, true) straight to
 * uuid works on a connection that never set the GUC (it is NULL), but
 * raises on a connection that has run a tenant transaction (it is ''
 * afterwards). The required form wraps it in nullif(..., ''). See
 * "Required RLS" in CLAUDE.md and migration 0016 in the financial module.
 */

type PolicyRow = {
  tablename: string;
  policyname: string;
  qual: string | null;
  with_check: string | null;
};

const SOME_TENANT = '00000000-0000-0000-0000-0000000ac501';
const SOME_USER = '00000000-0000-0000-0000-0000000ac5a1';

let superuserDb: Database;
let policies: PolicyRow[];

beforeAll(async () => {
  ({ superuserDb } = await buildTestApp());
  const rows = await superuserDb.execute(
    sql`select tablename, policyname, qual, with_check
        from pg_policies where schemaname = 'app' order by tablename, policyname`,
  );
  // Another test file creates and drops a fixture table in this schema
  // while this one runs. It is no migration's table, and listing it here
  // made the query further down fail whenever it was dropped in between.
  const fixtureTable = TEST_FIXTURE_TABLE.replace(/^app\./, '');
  policies = rows
    .map((row) => ({
      tablename: String(row.tablename),
      policyname: String(row.policyname),
      qual: row.qual === null ? null : String(row.qual),
      with_check: row.with_check === null ? null : String(row.with_check),
    }))
    .filter((policy) => policy.tablename !== fixtureTable);
});

describe('RLS policies in the app schema', () => {
  it('exist for the tenant-scoped tables', () => {
    // A sanity floor, so the checks below cannot pass on an empty list.
    expect(policies.length).toBeGreaterThanOrEqual(11);
    expect(policies.map((p) => p.tablename)).toEqual(
      expect.arrayContaining(['legal_entities', 'transactions', 'business_units']),
    );
  });

  it('never cast a GUC to uuid without nullif', () => {
    // Postgres prints the expression as
    //   (NULLIF(current_setting('app.x'::text, true), ''::text))::uuid
    // An expression that mentions current_setting must contain exactly as
    // many NULLIF(current_setting( as current_setting( occurrences.
    const offenders: string[] = [];
    for (const policy of policies) {
      for (const expression of [policy.qual, policy.with_check]) {
        if (expression === null) continue;
        const reads = expression.split('current_setting(').length - 1;
        const guarded = expression.split('NULLIF(current_setting(').length - 1;
        if (reads !== guarded) {
          offenders.push(`${policy.tablename}.${policy.policyname}: ${expression}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('return no rows outside a tenant transaction on a connection that has run one', async () => {
    const userDbUrl = process.env.SUPABASE_USER_MODE_DB_URL;
    if (!userDbUrl) throw new Error('SUPABASE_USER_MODE_DB_URL is required');
    // One connection only, so the query below is guaranteed to reuse the
    // connection the tenant transaction ran on.
    const db = getUserModeDb({ databaseUrl: userDbUrl, maxConnections: 1 });
    await withExplicitTenant(db, SOME_TENANT, SOME_USER, (tx) => tx.execute(sql`select 1`));

    const tables = [...new Set(policies.map((p) => p.tablename))];
    for (const table of tables) {
      const rows = await db.execute(
        sql`select count(*)::int as n from app.${sql.identifier(table)}`,
      );
      expect(rows[0]?.n, `app.${table} outside a tenant transaction`).toBe(0);
    }
  });
});
