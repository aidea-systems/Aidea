import type { Database } from '@bi/db';
import { sql } from 'drizzle-orm';

/**
 * Test-only fixture: a minimal tenant-scoped table that follows the
 * standard RLS pattern from ADR 0010 / ADR 0004. We don't have a real
 * tenant-scoped business table yet (LegalEntity et al land later), so the
 * cross-tenant RLS isolation test creates this table at runtime, asserts
 * isolation, and drops it in teardown. Not a committed migration — kept
 * inside the test boundary on purpose.
 *
 * Mirrors the policy shape every business table uses: USING clause
 * filters on
 * tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid
 * (two-argument form so an unset GUC returns NULL, and nullif so the ''
 * it reads as after a tenant transaction is NULL too — see migrations
 * 0003 and 0016).
 *
 * DDL (create table / policy / grant) requires CREATE on schema `app`.
 * `app_service` only has USAGE per migration 0002, so the fixture takes a
 * separate superuser-backed Database client (DATABASE_URL postgres user).
 * Seeding and reads can use the regular service-mode client.
 */

export const TEST_FIXTURE_TABLE = 'app._test_tenant_scoped';

export async function createTestFixtureTable(superuserDb: Database): Promise<void> {
  await superuserDb.execute(sql.raw(`drop table if exists ${TEST_FIXTURE_TABLE}`));
  await superuserDb.execute(
    sql.raw(`
    create table ${TEST_FIXTURE_TABLE} (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      name text not null
    )
  `),
  );
  await superuserDb.execute(sql.raw(`alter table ${TEST_FIXTURE_TABLE} enable row level security`));
  await superuserDb.execute(
    sql.raw(`
    create policy tenant_isolation on ${TEST_FIXTURE_TABLE}
      for all to app_user
      using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  `),
  );
  await superuserDb.execute(
    sql.raw(`grant select, insert, update on ${TEST_FIXTURE_TABLE} to app_user, app_service`),
  );
}

export async function dropTestFixtureTable(superuserDb: Database): Promise<void> {
  await superuserDb.execute(sql.raw(`drop table if exists ${TEST_FIXTURE_TABLE}`));
}

export async function seedTestFixtureRow(
  serviceDb: Database,
  tenantId: string,
  name: string,
): Promise<void> {
  await serviceDb.execute(
    sql`insert into app._test_tenant_scoped (tenant_id, name) values (${tenantId}, ${name})`,
  );
}

export async function selectAllTestFixture(
  db: Database,
): Promise<readonly { tenant_id: string; name: string }[]> {
  const rows = await db.execute(
    sql`select tenant_id, name from app._test_tenant_scoped order by name`,
  );
  return rows as unknown as readonly { tenant_id: string; name: string }[];
}
