import type { Database } from '@bi/db';
import { sql } from 'drizzle-orm';

/** The actor the fixture grants are written by. It need not exist anywhere. */
const FIXTURE_ACTOR = '00000000-0000-0000-0000-000000000001';

/**
 * Gives a test user the role `owner` at the group of a tenant, if they
 * do not hold it (ADR 0026).
 *
 * A suite that tests something other than roles wants its users to be
 * able to do everything, as every user could before roles existed and
 * as the migration left every real user. Call it beside the insert of
 * the user's access row; a row that is not active gets nothing.
 *
 * Written straight into the table in service mode, like the access row
 * itself: these fixtures stand in for what a migration or an owner did
 * long before the test begins. The grant stays in the database between
 * runs, as the access row does; no clean-up helper removes a grant at
 * the group.
 */
export async function ensureOwnerAtGroup(
  serviceDb: Database,
  row: { userId: string; tenantId: string; isActive: boolean },
): Promise<void> {
  if (!row.isActive) return;
  await serviceDb.execute(sql`
    insert into app.access_grants (tenant_id, user_id, role_id, place_kind, granted_by)
    values (${row.tenantId}::uuid, ${row.userId}::uuid, 'owner', 'group', ${FIXTURE_ACTOR}::uuid)
    on conflict (tenant_id, user_id, role_id)
      where place_kind = 'group' and revoked_at is null
      do nothing
  `);
}
