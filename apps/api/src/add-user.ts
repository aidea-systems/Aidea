import { parseArgs } from 'node:util';
import { isOk, isValidUuid, parseBusinessUnitId, parseLegalEntityId } from '@bi/core';
import { getServiceModeDb, getUserModeDb, tenants } from '@bi/db';
import { type GrantPlace, USER_NAME_MAX_LENGTH, isUserEmail, isUserName } from '@bi/org';
import { eq } from 'drizzle-orm';
import { ROLES, type RoleId } from './access.js';
import { allowIntoTenant, describeUser, ensureSignInUser, giveRole } from './sign-in-accounts.js';

/**
 * Adds a person: a sign-in account if there is none with that email,
 * the right to enter a tenant, and a role at a place (ADR 0026,
 * decision 10). Until people can be invited from the app, this is how
 * anyone but the first owner comes to use it.
 *
 *   pnpm users:add --email ana@example.com --role front-office --at unit:<id>
 *   pnpm users:add --email ivo@example.com --role finance --at company:<id>
 *   pnpm users:add --email mia@example.com --role owner --at group
 *
 *   --name <name>     the name screens show for the person; kept if they already have one
 *   --tenant <id>     the tenant; BI_DEV_TENANT_ID when left out
 *   --with-outlets    for a role at a venue: reach its outlets too
 *
 * Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, the two
 * database URLs, and BI_NEW_USER_PASSWORD when the account has to be
 * created. The password is read from the environment so that it is in
 * no command history, and is never printed. An account that exists
 * keeps the password it has.
 *
 * Safe to repeat: a role the person already holds there is left as it
 * is. A second run with another role or place adds that one; nothing
 * is taken back here.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see .env.example).`);
  return value;
}

function parsePlace(at: string, withOutlets: boolean): GrantPlace {
  if (at === 'group') {
    if (withOutlets) throw new Error('--with-outlets is for a role at a venue.');
    return { kind: 'group' };
  }
  const [kind, id, ...rest] = at.split(':');
  if (id === undefined || rest.length > 0) {
    throw new Error('--at is "group", "company:<id>" or "unit:<id>".');
  }
  if (kind === 'company') {
    if (withOutlets) throw new Error('--with-outlets is for a role at a venue.');
    const legalEntityId = parseLegalEntityId(id);
    if (!isOk(legalEntityId)) throw new Error('--at company:<id>: the id is not a UUID.');
    return { kind: 'company', legalEntityId: legalEntityId.value };
  }
  if (kind === 'unit') {
    const businessUnitId = parseBusinessUnitId(id);
    if (!isOk(businessUnitId)) throw new Error('--at unit:<id>: the id is not a UUID.');
    return { kind: 'unit', businessUnitId: businessUnitId.value, withOutlets };
  }
  throw new Error('--at is "group", "company:<id>" or "unit:<id>".');
}

function parseRole(role: string): RoleId {
  if (!Object.hasOwn(ROLES, role)) {
    throw new Error(`--role is one of: ${Object.keys(ROLES).join(', ')}.`);
  }
  return role as RoleId;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      role: { type: 'string' },
      at: { type: 'string' },
      name: { type: 'string' },
      tenant: { type: 'string' },
      'with-outlets': { type: 'boolean', default: false },
    },
  });
  if (!values.email || !values.role || !values.at) {
    throw new Error('Usage: pnpm users:add --email <address> --role <role> --at <place>');
  }
  const email = values.email.trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('--email is not an email address.');
  const roleId = parseRole(values.role);
  const place = parsePlace(values.at, values['with-outlets']);
  const name = values.name?.trim();
  if (name !== undefined && !isUserName(name)) {
    throw new Error(`--name is 1 to ${USER_NAME_MAX_LENGTH} characters.`);
  }
  if (!isUserEmail(email)) throw new Error('--email is too long.');
  const tenantId = values.tenant ?? required('BI_DEV_TENANT_ID');
  if (!isValidUuid(tenantId)) throw new Error('The tenant id is not a UUID.');

  const serviceDb = getServiceModeDb({ databaseUrl: required('SUPABASE_SERVICE_MODE_DB_URL') });
  const userDb = getUserModeDb({ databaseUrl: required('SUPABASE_USER_MODE_DB_URL') });

  // Control plane, service mode: the tenant is named explicitly.
  const tenant = await serviceDb
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const tenantName = tenant[0]?.name;
  if (tenantName === undefined) throw new Error(`There is no tenant ${tenantId}.`);

  const { userId, created } = await ensureSignInUser(
    {
      supabaseUrl: required('SUPABASE_URL'),
      serviceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
    },
    email,
    process.env.BI_NEW_USER_PASSWORD || undefined,
    { resetPassword: false },
  );
  // The profile, then the role, then the door: if the role is refused (no
  // such venue, say), the person is not left able to enter a tenant in
  // which they hold nothing. A profile alone opens nothing.
  await describeUser(userDb, tenantId, userId, {
    email,
    ...(name === undefined ? {} : { displayName: name }),
  });
  const grant = await giveRole(userDb, tenantId, userId, roleId, place);
  await allowIntoTenant(serviceDb, userId, tenantId);

  console.info(
    `${email}: account ${created ? 'created' : 'already existed'}; may enter "${tenantName}"; holds "${roleId}" at ${values.at}${
      grant.place.kind === 'unit' && grant.place.withOutlets ? ' and its outlets' : ''
    }.`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
