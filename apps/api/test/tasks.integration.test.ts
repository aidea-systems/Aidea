import { randomUUID } from 'node:crypto';
import { type BusinessUnitId, isOk, runWithTenantContext, unsafeBusinessUnitId } from '@bi/core';
import { type Database, tenants, userTenantAccess } from '@bi/db';
import { legalEntityLookup } from '@bi/financial';
import { type GrantPlace, businessUnitLookup, grantRole } from '@bi/org';
import { createTaskTemplate } from '@bi/tasks';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type RoleId, accessRoles } from '../src/access.js';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Tasks over HTTP (docs/modules/tasks.md; ADR 0028): a request said
 * once at the reception reaches housekeeping's own list, what a task is
 * about is checked at the composition root, and each role sees what it
 * may.
 *
 * One hotel with two rooms and a guest booked into the first. The
 * reception adds requests; two housekeepers, each linked to a staff
 * member, do them; the owner looks on.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000c701';
const TENANT_B = '00000000-0000-0000-0000-00000000c702';

const OWNER = '00000000-0000-0000-0000-0000000c70a1';
const RECEPTION = '00000000-0000-0000-0000-0000000c70a2';
const JASNA = '00000000-0000-0000-0000-0000000c70a3';
const MIRA = '00000000-0000-0000-0000-0000000c70a4';
const UNLINKED = '00000000-0000-0000-0000-0000000c70a5';
const IVAN = '00000000-0000-0000-0000-0000000c70a6';
const MANAGER = '00000000-0000-0000-0000-0000000c70a7';
const OUTSIDER = '00000000-0000-0000-0000-0000000c70b1';
const STAFF_USERS = [RECEPTION, JASNA, MIRA, UNLINKED, IVAN, MANAGER];

const OIB_COMPANY = '18683136487';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';
const NOW = new Date('2026-12-18T09:00:00.000Z');

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json };

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;
const tokens = new Map<string, string>();

let hotel: string;
let cafe: string;
let room101: string;
let room102: string;
let reservation: string;
let reservationCode: string;
let towels: string;
let taxi: string;
let jasna: string;
let mira: string;
let ivan: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'handover_notes',
      'task_links',
      'tasks',
      'task_templates',
      'minibar_checks',
      'minibar_items',
      'found_items',
      'housekeeping_tasks',
      'room_reservations',
      'rooms',
      'room_rate_plans',
      'room_types',
      'access_grants',
      'user_profiles',
      'staff_sessions',
      'staff_business_units',
      'staff_members',
      'business_unit_modules',
      'business_units',
      'party_tax_ids',
      'parties',
      'legal_entities',
    ]) {
      await tx.execute(
        sql.raw(`delete from app.${table} where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
      );
    }
  });
}

async function call(
  userId: string,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: Json,
): Promise<Answer> {
  const token = tokens.get(userId);
  if (token === undefined) throw new Error(`no token for ${userId}`);
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.body === '' ? {} : (res.json() as Json) };
}

async function created(url: string, payload: Json): Promise<Json> {
  const res = await call(OWNER, 'POST', url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

const U = (unitId: string, rest: string) => `/v1/business-units/${unitId}/${rest}`;
const tasksUrl = (rest = 'tasks') => U(hotel, `tasks/${rest}`);

const asOwner = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: TENANT_A, userId: OWNER, roles: [] }, fn);

async function give(userId: string, roleId: RoleId, unitId: string): Promise<void> {
  const place: GrantPlace = {
    kind: 'unit',
    businessUnitId: unsafeBusinessUnitId(unitId) satisfies BusinessUnitId,
    withOutlets: false,
  };
  const r = await asOwner(() =>
    grantRole(
      userDb,
      { roles: accessRoles, legalEntities: legalEntityLookup },
      {
        userId,
        roleId,
        place,
      },
    ),
  );
  if (!isOk(r)) throw new Error(`fixture grant: ${JSON.stringify(r.error)}`);
}

async function template(
  title: string,
  department: 'housekeeping' | 'front-office',
): Promise<string> {
  const r = await asOwner(() =>
    createTaskTemplate(
      userDb,
      { businessUnits: businessUnitLookup },
      {
        businessUnitId: unsafeBusinessUnitId(hotel),
        title,
        department,
        priority: 'normal',
        dueInMinutes: 15,
      },
    ),
  );
  if (!isOk(r)) throw new Error(`fixture template: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function link(userId: string, staffMemberId: string): Promise<void> {
  await serviceDb.execute(sql`
    insert into app.user_profiles (tenant_id, user_id, staff_member_id)
    values (${TENANT_A}::uuid, ${userId}::uuid, ${staffMemberId}::uuid)
  `);
}

/** A request as the reception's form sends it. */
const request = (overrides: Json = {}): Json => ({
  clientRequestId: randomUUID(),
  templateId: towels,
  ...overrides,
});
const add = (userId: string, overrides: Json = {}) =>
  call(userId, 'POST', tasksUrl(), request(overrides));
const added = async (overrides: Json = {}): Promise<Json> => {
  const res = await add(RECEPTION, overrides);
  if (res.status !== 201)
    throw new Error(`add answered ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};
const answer = (a: Answer) => [a.status, a.body.error];
const linksOf = (task: Json) => task.links as Json[];
const mineOf = async (userId: string) => (await call(userId, 'GET', tasksUrl('mine'))).body;

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp({ clock: () => NOW }));
  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Tasks API Test Tenant A' },
      { id: TENANT_B, name: 'Tasks API Test Tenant B' },
    ])
    .onConflictDoNothing();
  for (const row of [
    ...[OWNER, ...STAFF_USERS].map((userId) => ({ userId, tenantId: TENANT_A })),
    { userId: OUTSIDER, tenantId: TENANT_B },
  ]) {
    await serviceDb
      .insert(userTenantAccess)
      .values({ ...row, roles: [], isActive: true })
      .onConflictDoUpdate({
        target: [userTenantAccess.userId, userTenantAccess.tenantId],
        set: { isActive: true },
      });
  }
  await app.ready();
  for (const userId of [OWNER, ...STAFF_USERS, OUTSIDER]) {
    tokens.set(userId, await signTestJwt(userId));
  }
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
  await ensureOwnerAtGroup(serviceDb, { userId: OWNER, tenantId: TENANT_A, isActive: true });
  await ensureOwnerAtGroup(serviceDb, { userId: OUTSIDER, tenantId: TENANT_B, isActive: true });

  const legalEntityId = String(
    (await created('/v1/legal-entities', { name: 'Hotels Tasks Co', oib: OIB_COMPANY })).id,
  );
  // A hotel's preset switches tasks and accommodation on; a cafe's switches neither.
  hotel = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Hotel', industry: 'hotel' })).id,
  );
  cafe = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Caffe bar', industry: 'cafe' }))
      .id,
  );
  const rooms = (rest: string) => U(hotel, `accommodation/${rest}`);
  const double = String(
    (
      await created(rooms('room-types'), {
        name: 'Double',
        capacity: 2,
        rate: { amount: 11800, currency: 'EUR' },
      })
    ).id,
  );
  room101 = String(
    (await created(rooms('rooms'), { roomTypeId: double, number: '101', floor: 1 })).id,
  );
  room102 = String(
    (await created(rooms('rooms'), { roomTypeId: double, number: '102', floor: 1 })).id,
  );
  const flexible = String((await created(rooms('rate-plans'), { name: 'Flexible rate' })).id);
  const stay = await created(rooms('reservations'), {
    clientRequestId: randomUUID(),
    guestName: 'Ana Anić',
    adults: 2,
    roomTypeId: double,
    roomId: room101,
    arrival: '2026-12-18',
    departure: '2026-12-20',
    ratePlanId: flexible,
  });
  reservation = String(stay.id);
  reservationCode = String(stay.code);

  towels = await template('Extra towels', 'housekeeping');
  taxi = await template('Call a taxi', 'front-office');
  jasna = String(
    (await created('/v1/staff', { name: 'Jasna', pin: '4821', businessUnitIds: [hotel] })).id,
  );
  mira = String(
    (await created('/v1/staff', { name: 'Mira', pin: '4821', businessUnitIds: [hotel] })).id,
  );
  ivan = String(
    (await created('/v1/staff', { name: 'Ivan', pin: '4821', businessUnitIds: [hotel] })).id,
  );
  await link(JASNA, jasna);
  await link(MIRA, mira);
  await link(IVAN, ivan);

  await give(RECEPTION, 'front-office', hotel);
  await give(JASNA, 'housekeeping', hotel);
  await give(MIRA, 'housekeeping', hotel);
  await give(UNLINKED, 'housekeeping', hotel);
  await give(IVAN, 'maintenance', hotel);
  await give(MANAGER, 'general-manager', hotel);
});

describe('tasks behind their switch', () => {
  it('answer only for a venue that has them on, and only to its own tenant', async () => {
    expect((await call(OWNER, 'GET', tasksUrl())).body).toEqual({ tasks: [] });

    const off = await call(OWNER, 'GET', U(cafe, 'tasks/tasks'));
    expect([off.status, off.body.error, off.body.moduleKey]).toEqual([
      403,
      'module_not_enabled',
      'tasks',
    ]);
    expect((await call(OWNER, 'GET', U(MISSING_UUID, 'tasks/tasks'))).status).toBe(404);
    expect((await call(OUTSIDER, 'GET', tasksUrl())).status).toBe(404);
  });

  it('offer the venue’s kinds of request', async () => {
    const res = await call(RECEPTION, 'GET', tasksUrl('templates'));
    expect(res.status).toBe(200);
    // In the order they were added: a kind given no order goes last.
    expect(res.body.templates).toEqual([
      expect.objectContaining({
        id: towels,
        title: 'Extra towels',
        department: 'housekeeping',
        priority: 'normal',
        dueInMinutes: 15,
        isActive: true,
      }),
      expect.objectContaining({ id: taxi, title: 'Call a taxi', department: 'front-office' }),
    ]);
  });
});

describe('a guest’s request, said once', () => {
  it('goes from the reception to housekeeping’s own list and back as done', async () => {
    // The receptionist picks "Extra towels" on the guest's stay.
    const task = await added({
      detail: '2',
      about: [
        { kind: 'room', id: room101 },
        { kind: 'reservation', id: reservation },
      ],
    });
    expect(task).toMatchObject({
      title: 'Extra towels',
      detail: '2',
      department: 'housekeeping',
      priority: 'normal',
      source: 'guest-request',
      status: 'open',
      dueAt: '2026-12-18T09:15:00.000Z',
      assigneeStaffMemberId: null,
      createdBy: RECEPTION,
    });
    expect(linksOf(task)).toEqual([
      { module: 'accommodation', kind: 'reservation', id: reservation, label: reservationCode },
      { module: 'accommodation', kind: 'room', id: room101, label: '101' },
    ]);

    // It is on every housekeeper's list: with the room, without the stay.
    for (const who of [JASNA, MIRA]) {
      const mine = await mineOf(who);
      expect(mine.departments).toEqual(['housekeeping']);
      const [offered] = mine.tasks as Json[];
      expect(offered).toMatchObject({ id: task.id, title: 'Extra towels', detail: '2' });
      expect(linksOf(offered as Json)).toEqual([
        { module: 'accommodation', kind: 'room', id: room101, label: '101' },
      ]);
    }

    // Jasna brings them and says so: the task is hers, and done.
    const done = await call(JASNA, 'POST', tasksUrl(`mine/${String(task.id)}/complete`));
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      status: 'done',
      assigneeStaffMemberId: jasna,
      assigneeName: 'Jasna',
      completedBy: JASNA,
    });
    expect(linksOf(done.body)).toHaveLength(1);
    expect((await mineOf(MIRA)).tasks).toEqual([]);

    // The reception sees it on the stay.
    const ofStay = await call(
      RECEPTION,
      'GET',
      `${tasksUrl()}?aboutKind=reservation&aboutId=${reservation}`,
    );
    expect(ofStay.status).toBe(200);
    expect(ofStay.body.tasks).toEqual([
      expect.objectContaining({ id: task.id, status: 'done', assigneeName: 'Jasna' }),
    ]);
    expect(((ofStay.body.tasks as Json[])[0] as Json).history).toEqual([
      { status: 'open', at: '2026-12-18T09:00:00.000Z', by: RECEPTION },
      { status: 'done', at: '2026-12-18T09:00:00.000Z', by: JASNA },
    ]);
  });

  it('is an ordinary task when it is about a room and no stay', async () => {
    const task = await added({ about: [{ kind: 'room', id: room102 }] });
    expect(task.source).toBe('manual');
    const ofRoom = await call(RECEPTION, 'GET', `${tasksUrl()}?aboutKind=room&aboutId=${room102}`);
    expect((ofRoom.body.tasks as Json[]).map((t) => t.id)).toEqual([task.id]);
  });

  it('is made once however often the form is sent', async () => {
    const body = request({ about: [{ kind: 'room', id: room101 }] });
    const first = await call(RECEPTION, 'POST', tasksUrl(), body);
    const second = await call(RECEPTION, 'POST', tasksUrl(), body);
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.body.id).toBe(first.body.id);
    expect((await call(RECEPTION, 'GET', tasksUrl())).body.tasks).toHaveLength(1);
  });
});

describe('what a task is about is checked before anything is written', () => {
  const none = async () => expect((await call(OWNER, 'GET', tasksUrl())).body.tasks).toEqual([]);

  it('refuses a room or a stay that is not there', async () => {
    expect(answer(await add(RECEPTION, { about: [{ kind: 'room', id: MISSING_UUID }] }))).toEqual([
      404,
      'about_not_found',
    ]);
    expect(
      answer(await add(RECEPTION, { about: [{ kind: 'reservation', id: MISSING_UUID }] })),
    ).toEqual([404, 'about_not_found']);
    expect(answer(await add(RECEPTION, { about: [{ kind: 'room', id: 'nope' }] }))).toEqual([
      400,
      'invalid_about_id',
    ]);
    await none();
  });

  it('refuses a stay that holds another room, a stay that is over, and two rooms', async () => {
    expect(
      answer(
        await add(RECEPTION, {
          about: [
            { kind: 'room', id: room102 },
            { kind: 'reservation', id: reservation },
          ],
        }),
      ),
    ).toEqual([409, 'ReservationNotInRoom']);
    expect(
      answer(
        await add(RECEPTION, {
          about: [
            { kind: 'room', id: room101 },
            { kind: 'room', id: room102 },
          ],
        }),
      ),
    ).toEqual([400, 'DuplicateAboutKind']);

    const cancelled = await call(
      OWNER,
      'POST',
      U(hotel, `accommodation/reservations/${reservation}/cancel`),
      {},
    );
    expect(cancelled.status).toBe(200);
    expect(
      answer(await add(RECEPTION, { about: [{ kind: 'reservation', id: reservation }] })),
    ).toEqual([409, 'ReservationNotCurrent']);
    await none();
  });

  it('refuses a kind it does not know, and a module that is off for the venue', async () => {
    expect(answer(await add(RECEPTION, { about: [{ kind: 'table', id: room101 }] }))).toEqual([
      400,
      'invalid_body',
    ]);

    const off = await call(
      OWNER,
      'POST',
      `/v1/business-units/${hotel}/modules/accommodation/disable`,
      {},
    );
    expect(off.status).toBe(200);
    const refused = await add(RECEPTION, { about: [{ kind: 'room', id: room101 }] });
    expect([refused.status, refused.body.error, refused.body.moduleKey]).toEqual([
      403,
      'module_not_enabled',
      'accommodation',
    ]);
    // A task about nothing needs no other module.
    expect((await add(RECEPTION)).status).toBe(201);
  });
});

describe('who sees what', () => {
  it('lets a housekeeper read and do their own work, and nothing else of the tasks', async () => {
    const task = await added({ about: [{ kind: 'room', id: room101 }] });
    for (const [method, url] of [
      ['GET', tasksUrl()],
      ['GET', tasksUrl('templates')],
      ['GET', tasksUrl(`tasks/${String(task.id)}`)],
      ['POST', tasksUrl()],
      ['POST', tasksUrl(`tasks/${String(task.id)}/assign`)],
      ['POST', tasksUrl(`tasks/${String(task.id)}/cancel`)],
      ['POST', tasksUrl(`tasks/${String(task.id)}/complete`)],
    ] as const) {
      const res = await call(JASNA, method, url, method === 'POST' ? {} : undefined);
      expect([url, res.status, res.body.error]).toEqual([url, 403, 'not_permitted']);
    }
    expect((await call(JASNA, 'GET', tasksUrl('mine'))).status).toBe(200);
  });

  it('keeps another department’s task, and a colleague’s, from a housekeeper', async () => {
    const frontOffice = await added({ templateId: taxi });
    const mirasTask = await added({ assigneeStaffMemberId: mira });
    expect((await mineOf(JASNA)).tasks).toEqual([]);
    for (const id of [frontOffice.id, mirasTask.id]) {
      expect(answer(await call(JASNA, 'POST', tasksUrl(`mine/${String(id)}/start`)))).toEqual([
        404,
        'task_not_found',
      ]);
    }
    // The receptionist works in the front office: the taxi is offered to her, if she is linked.
    expect((await mineOf(RECEPTION)).departments).toEqual(['front-office']);
  });

  it('gives an untaken task to the first who starts it; the second finds it gone', async () => {
    const task = await added();
    const first = await call(JASNA, 'POST', tasksUrl(`mine/${String(task.id)}/start`));
    expect(first.body).toMatchObject({ status: 'in-progress', assigneeStaffMemberId: jasna });
    expect(answer(await call(MIRA, 'POST', tasksUrl(`mine/${String(task.id)}/start`)))).toEqual([
      404,
      'task_not_found',
    ]);
  });

  it('gives a user with no staff member an empty list and no step', async () => {
    const task = await added();
    expect(await mineOf(UNLINKED)).toEqual({
      staffMember: null,
      departments: ['housekeeping'],
      tasks: [],
    });
    expect(
      answer(await call(UNLINKED, 'POST', tasksUrl(`mine/${String(task.id)}/complete`))),
    ).toEqual([409, 'not_linked_to_staff']);
  });

  it('never shows a stay on a housekeeper’s list, by id or by number', async () => {
    const task = await added({
      about: [
        { kind: 'room', id: room101 },
        { kind: 'reservation', id: reservation },
      ],
    });
    const mine = await mineOf(JASNA);
    expect((mine.tasks as Json[])[0]).toMatchObject({ id: task.id });
    expect(JSON.stringify(mine)).not.toContain(reservation);
    expect(JSON.stringify(mine)).not.toContain(reservationCode);

    const started = await call(JASNA, 'POST', tasksUrl(`mine/${String(task.id)}/start`));
    expect(JSON.stringify(started.body)).not.toContain(reservation);
  });
});

describe('a fault', () => {
  const fault = (overrides: Json = {}): Json => ({
    clientRequestId: randomUUID(),
    title: 'Lamp does not work',
    priority: 'normal',
    about: [{ kind: 'room', id: room101 }],
    ...overrides,
  });
  const report = (userId: string, overrides: Json = {}) =>
    call(userId, 'POST', tasksUrl('faults'), fault(overrides));

  it('goes from the housekeeper who found it to the technician’s list, and the reception sees it', async () => {
    // A housekeeper may say that something is broken, and may add no task.
    const reported = await report(JASNA, { detail: '  By the bed ' });
    expect(reported.status).toBe(201);
    expect(reported.body).toMatchObject({
      title: 'Lamp does not work',
      detail: 'By the bed',
      department: 'maintenance',
      priority: 'normal',
      source: 'maintenance',
      status: 'open',
      // Three days for a normal fault.
      dueAt: '2026-12-21T09:00:00.000Z',
      createdBy: JASNA,
    });
    expect(linksOf(reported.body)).toEqual([
      { module: 'accommodation', kind: 'room', id: room101, label: '101' },
    ]);
    expect((await add(JASNA)).status).toBe(403);

    // It is not on a housekeeper's list; it is on the technician's.
    await added();
    expect(((await mineOf(JASNA)).tasks as Json[]).map((t) => t.source)).toEqual(['manual']);
    const ivans = await mineOf(IVAN);
    expect(ivans.departments).toEqual(['maintenance']);
    expect((ivans.tasks as Json[]).map((t) => t.id)).toEqual([reported.body.id]);

    const started = await call(IVAN, 'POST', tasksUrl(`mine/${String(reported.body.id)}/start`));
    expect(started.body).toMatchObject({
      status: 'in-progress',
      assigneeStaffMemberId: ivan,
      assigneeName: 'Ivan',
    });

    // The reception reads the venue's faults, and the room's.
    const faults = await call(RECEPTION, 'GET', `${tasksUrl()}?source=maintenance`);
    expect((faults.body.tasks as Json[]).map((t) => [t.id, t.status, t.assigneeName])).toEqual([
      [reported.body.id, 'in-progress', 'Ivan'],
    ]);
    const ofRoom = await call(
      RECEPTION,
      'GET',
      `${tasksUrl()}?aboutKind=room&aboutId=${room101}&source=maintenance`,
    );
    expect(ofRoom.body.tasks).toHaveLength(1);
    expect((await call(RECEPTION, 'GET', `${tasksUrl()}?source=guest-request`)).body.tasks).toEqual(
      [],
    );
  });

  it('is due by its priority, may be about nothing, and is made once', async () => {
    const due = async (priority: string) =>
      (await report(RECEPTION, { priority, about: [] })).body.dueAt;
    expect(await due('urgent')).toBe('2026-12-18T13:00:00.000Z');
    expect(await due('high')).toBe('2026-12-19T09:00:00.000Z');
    expect(await due('low')).toBe('2026-12-25T09:00:00.000Z');

    const body = fault();
    const first = await call(IVAN, 'POST', tasksUrl('faults'), body);
    const second = await call(IVAN, 'POST', tasksUrl('faults'), body);
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.body.id).toBe(first.body.id);
  });

  it('refuses what is malformed, a stay, and a room that is not there', async () => {
    const refused: [Json, number, string][] = [
      [{ title: '   ' }, 400, 'invalid_body'],
      [{ priority: 'critical' }, 400, 'invalid_body'],
      [{ clientRequestId: 'nope' }, 400, 'invalid_client_request_id'],
      [{ about: [{ kind: 'reservation', id: reservation }] }, 400, 'invalid_body'],
      [{ department: 'housekeeping' }, 400, 'invalid_body'],
      [{ about: [{ kind: 'room', id: MISSING_UUID }] }, 404, 'about_not_found'],
    ];
    for (const [change, status, error] of refused) {
      expect(answer(await report(JASNA, change))).toEqual([status, error]);
    }
    expect(answer(await call(RECEPTION, 'GET', `${tasksUrl()}?source=elsewhere`))).toEqual([
      400,
      'invalid_query',
    ]);
    expect((await call(OWNER, 'GET', tasksUrl())).body.tasks).toEqual([]);
  });

  it('takes an urgent task like any other', async () => {
    const res = await call(RECEPTION, 'POST', tasksUrl(), {
      clientRequestId: randomUUID(),
      title: 'Clean the room now',
      department: 'housekeeping',
      priority: 'urgent',
      dueInMinutes: 20,
    });
    expect([res.status, res.body.priority]).toEqual([201, 'urgent']);
  });
});

describe('handover notes', () => {
  const handoverUrl = (rest = '') => tasksUrl(`handover${rest}`);
  const TEXT = 'Ana Anić in 101 pays tomorrow morning.';
  const note = (overrides: Json = {}): Json => ({
    clientRequestId: randomUUID(),
    shift: 'Evening',
    text: TEXT,
    ...overrides,
  });
  const write = (userId: string, overrides: Json = {}) =>
    call(userId, 'POST', handoverUrl(), note(overrides));
  const read = async (userId: string) => (await call(userId, 'GET', handoverUrl())).body;
  const idsOf = (body: Json) => (body.notes as Json[]).map((entry) => entry.id);

  it('of the reception are read by the reception and by whoever runs the hotel, never by housekeeping', async () => {
    // A name to show: the receptionist has a profile, the manager none.
    await serviceDb.execute(sql`
      insert into app.user_profiles (tenant_id, user_id, display_name)
      values (${TENANT_A}::uuid, ${RECEPTION}::uuid, 'Marta')
    `);
    const written = await write(RECEPTION);
    expect(written.status).toBe(201);
    expect(written.body).toMatchObject({
      department: 'front-office',
      shift: 'Evening',
      text: TEXT,
      writtenAt: NOW.toISOString(),
      writtenBy: RECEPTION,
      writtenByName: 'Marta',
      acknowledgedAt: null,
      acknowledgedBy: null,
      acknowledgedByName: null,
    });
    const id = String(written.body.id);

    expect(await read(RECEPTION)).toMatchObject({ departments: ['front-office'] });
    expect(idsOf(await read(RECEPTION))).toEqual([id]);
    expect(await read(MANAGER)).toMatchObject({ departments: 'all' });
    expect(idsOf(await read(MANAGER))).toEqual([id]);
    expect(idsOf(await read(OWNER))).toEqual([id]);

    // Housekeeping and maintenance read their own department's, which has none: nothing of the guest reaches them.
    for (const userId of [JASNA, IVAN]) {
      const theirs = await call(userId, 'GET', handoverUrl());
      expect(theirs.status).toBe(200);
      expect(theirs.body.notes).toEqual([]);
      expect(JSON.stringify(theirs.body)).not.toContain('Anić');
      expect(answer(await call(userId, 'POST', handoverUrl(`/${id}/acknowledge`)))).toEqual([
        404,
        'handover_note_not_found',
      ]);
    }
    expect(await read(JASNA)).toMatchObject({ departments: ['housekeeping'] });
    expect(await read(IVAN)).toMatchObject({ departments: ['maintenance'] });

    // Marked as read once: the manager first, and the receptionist's own press changes nothing.
    const marked = await call(MANAGER, 'POST', handoverUrl(`/${id}/acknowledge`));
    expect(marked.status).toBe(200);
    expect(marked.body).toMatchObject({
      id,
      acknowledgedAt: NOW.toISOString(),
      acknowledgedBy: MANAGER,
      acknowledgedByName: null,
    });
    const again = await call(RECEPTION, 'POST', handoverUrl(`/${id}/acknowledge`));
    expect([again.status, again.body.acknowledgedBy]).toEqual([200, MANAGER]);
    expect((await read(RECEPTION)).notes).toEqual([
      expect.objectContaining({ id, acknowledgedBy: MANAGER }),
    ]);
  });

  it('are for the writer’s own department, or the one chosen by someone who reads the whole hotel', async () => {
    const rooms = await write(JASNA, { text: 'Trolley 2 has a loose wheel.' });
    expect([rooms.status, rooms.body.department]).toEqual([201, 'housekeeping']);
    // Naming one's own department is as good as leaving it out; another's is refused.
    expect((await write(JASNA, { department: 'housekeeping' })).status).toBe(201);
    const reaching = await write(JASNA, { department: 'front-office' });
    expect([reaching.status, reaching.body.error, reaching.body.permission]).toEqual([
      403,
      'not_permitted',
      'handover.all',
    ]);

    // Whoever runs the hotel works in no department and has to say whose note it is.
    expect(answer(await write(MANAGER))).toEqual([400, 'department_required']);
    const forRooms = await write(MANAGER, { department: 'housekeeping', text: 'Deep clean on 3.' });
    expect([forRooms.status, forRooms.body.department]).toEqual([201, 'housekeeping']);

    expect(idsOf(await read(JASNA))).toHaveLength(3);
    expect(idsOf(await read(MIRA))).toEqual(idsOf(await read(JASNA)));
    expect(idsOf(await read(RECEPTION))).toEqual([]);
    // A colleague of the same department may mark it.
    const marked = await call(MIRA, 'POST', handoverUrl(`/${String(rooms.body.id)}/acknowledge`));
    expect([marked.status, marked.body.acknowledgedBy]).toEqual([200, MIRA]);
  });

  it('are made once however often the form is sent', async () => {
    const clientRequestId = randomUUID();
    const first = await write(RECEPTION, { clientRequestId });
    const second = await write(RECEPTION, { clientRequestId, text: 'Something else.' });
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.text).toBe(TEXT);
    expect(idsOf(await read(RECEPTION))).toHaveLength(1);
  });

  it('refuse what is malformed without repeating the text, and answer for a hotel that has tasks on', async () => {
    const tooLong = await write(RECEPTION, { text: `Ana Anić ${'x'.repeat(800)}` });
    expect(answer(tooLong)).toEqual([400, 'invalid_body']);
    expect(JSON.stringify(tooLong.body)).not.toContain('Anić');
    expect(answer(await write(RECEPTION, { text: '   ' }))).toEqual([400, 'invalid_body']);
    expect(answer(await write(RECEPTION, { shift: '' }))).toEqual([400, 'invalid_body']);
    expect(answer(await write(RECEPTION, { department: 'garden' }))).toEqual([400, 'invalid_body']);
    expect(answer(await write(RECEPTION, { writtenBy: OWNER }))).toEqual([400, 'invalid_body']);
    expect(answer(await write(RECEPTION, { clientRequestId: 'nope' }))).toEqual([
      400,
      'invalid_client_request_id',
    ]);
    expect(answer(await call(RECEPTION, 'POST', handoverUrl('/nope/acknowledge')))).toEqual([
      400,
      'invalid_handover_note_id',
    ]);
    expect(
      answer(await call(RECEPTION, 'POST', handoverUrl(`/${MISSING_UUID}/acknowledge`))),
    ).toEqual([404, 'handover_note_not_found']);
    expect(idsOf(await read(OWNER))).toEqual([]);

    const off = await call(OWNER, 'GET', U(cafe, 'tasks/handover'));
    expect([off.status, off.body.error]).toEqual([403, 'module_not_enabled']);
    expect((await call(OUTSIDER, 'GET', handoverUrl())).status).toBe(404);
  });
});

describe('the steps of a task over HTTP', () => {
  const step = (id: unknown, action: string, body?: Json) =>
    call(RECEPTION, 'POST', tasksUrl(`tasks/${String(id)}/${action}`), body);

  it('assigns, starts, finishes, opens again and cancels', async () => {
    const task = await added();
    expect((await step(task.id, 'assign', { staffMemberId: mira })).body).toMatchObject({
      assigneeStaffMemberId: mira,
      assigneeName: 'Mira',
    });
    expect((await step(task.id, 'start')).body.status).toBe('in-progress');
    expect((await step(task.id, 'complete')).body).toMatchObject({
      status: 'done',
      completedBy: RECEPTION,
    });
    expect((await step(task.id, 'reopen')).body).toMatchObject({
      status: 'open',
      completedAt: null,
      startedAt: null,
    });
    const cancelled = await step(task.id, 'cancel', { reason: '  Wrong room  ' });
    expect(cancelled.body).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'Wrong room',
      cancelledBy: RECEPTION,
    });
    const refused = await step(task.id, 'start');
    expect([refused.status, refused.body.error, refused.body.status]).toEqual([
      409,
      'TaskStepNotAllowed',
      'cancelled',
    ]);

    const read = await call(RECEPTION, 'GET', tasksUrl(`tasks/${String(task.id)}`));
    expect((read.body.history as Json[]).map((e) => e.status)).toEqual([
      'open',
      'in-progress',
      'done',
      'open',
      'cancelled',
    ]);
  });

  it('answers what is malformed or not there', async () => {
    const task = await added();
    expect(answer(await step('nope', 'start'))).toEqual([400, 'invalid_task_id']);
    expect(answer(await step(MISSING_UUID, 'start'))).toEqual([404, 'task_not_found']);
    expect(answer(await step(task.id, 'cancel', {}))).toEqual([400, 'invalid_body']);
    expect(answer(await step(task.id, 'cancel', { reason: '   ' }))).toEqual([400, 'invalid_body']);
    expect(answer(await step(task.id, 'assign', {}))).toEqual([400, 'invalid_body']);
    expect(answer(await step(task.id, 'assign', { staffMemberId: 'x' }))).toEqual([
      400,
      'invalid_staff_member_id',
    ]);
    expect(answer(await step(task.id, 'assign', { staffMemberId: MISSING_UUID }))).toEqual([
      409,
      'StaffMemberNotAtVenue',
    ]);
    expect(answer(await call(RECEPTION, 'GET', tasksUrl(`tasks/${MISSING_UUID}`)))).toEqual([
      404,
      'task_not_found',
    ]);
  });

  it('takes a task said in full, and refuses a body that is neither that nor a template', async () => {
    const full = {
      clientRequestId: randomUUID(),
      title: '  Sweep the terrace ',
      department: 'service',
      priority: 'low',
      dueInMinutes: 120,
    };
    const res = await call(RECEPTION, 'POST', tasksUrl(), full);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: 'Sweep the terrace',
      department: 'service',
      priority: 'low',
      templateId: null,
      dueAt: '2026-12-18T11:00:00.000Z',
    });

    const bodies: [Json, string][] = [
      [{ clientRequestId: randomUUID() }, 'invalid_task_content'],
      [{ ...full, clientRequestId: randomUUID(), templateId: towels }, 'invalid_task_content'],
      [{ clientRequestId: randomUUID(), title: 'Sweep', priority: 'low' }, 'invalid_task_content'],
      [{ ...full, clientRequestId: 'nope' }, 'invalid_client_request_id'],
      [{ ...full, clientRequestId: randomUUID(), department: 'garden' }, 'invalid_body'],
      [{ ...full, clientRequestId: randomUUID(), dueInMinutes: 0 }, 'invalid_body'],
      [{ ...full, clientRequestId: randomUUID(), status: 'done' }, 'invalid_body'],
      [{ clientRequestId: randomUUID(), templateId: 'nope' }, 'invalid_task_template_id'],
    ];
    for (const [body, error] of bodies) {
      expect(answer(await call(RECEPTION, 'POST', tasksUrl(), body))).toEqual([400, error]);
    }
    expect(
      answer(await call(RECEPTION, 'POST', tasksUrl(), request({ templateId: MISSING_UUID }))),
    ).toEqual([404, 'task_template_not_found']);
  });
});

describe('a venue’s own kinds of request', () => {
  const templatesUrl = (rest = '') => tasksUrl(`templates${rest}`);
  const dryer = {
    title: '  Hair dryer ',
    department: 'housekeeping',
    priority: 'normal',
    dueInMinutes: 20,
  };
  const offered = async (query = '') =>
    ((await call(RECEPTION, 'GET', templatesUrl(query))).body.templates as Json[]).map(
      (t) => t.title,
    );

  it('are kept by whoever runs the hotel: one is added and offered at once, changed, and switched off and on', async () => {
    const made = await call(MANAGER, 'POST', templatesUrl(), dryer);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      title: 'Hair dryer',
      department: 'housekeeping',
      priority: 'normal',
      dueInMinutes: 20,
      isActive: true,
      deactivatedAt: null,
    });
    const id = String(made.body.id);

    // It goes last, and the reception is offered it at once.
    expect(await offered()).toEqual(['Extra towels', 'Call a taxi', 'Hair dryer']);
    const task = await added({ templateId: id });
    expect(task.title).toBe('Hair dryer');

    const changed = await call(MANAGER, 'PATCH', templatesUrl(`/${id}`), {
      title: 'Hair dryer to the room',
      priority: 'high',
      dueInMinutes: 30,
    });
    expect([changed.status, changed.body.title, changed.body.priority]).toEqual([
      200,
      'Hair dryer to the room',
      'high',
    ]);
    // The task made before keeps its words.
    expect((await call(RECEPTION, 'GET', tasksUrl(`tasks/${task.id}`))).body).toMatchObject({
      title: 'Hair dryer',
      priority: 'normal',
    });
    // A change of nothing answers it as it is.
    const same = await call(MANAGER, 'PATCH', templatesUrl(`/${id}`), {});
    expect([same.status, same.body.title]).toEqual([200, 'Hair dryer to the room']);

    const off = await call(MANAGER, 'POST', templatesUrl(`/${id}/deactivate`));
    expect([off.status, off.body.isActive, typeof off.body.deactivatedAt]).toEqual([
      200,
      false,
      'string',
    ]);
    expect(await offered()).toEqual(['Extra towels', 'Call a taxi']);
    expect(await offered('?includeInactive=true')).toEqual([
      'Extra towels',
      'Call a taxi',
      'Hair dryer to the room',
    ]);
    expect(answer(await add(RECEPTION, { templateId: id }))).toEqual([409, 'TaskTemplateInactive']);
    expect(
      answer(await call(MANAGER, 'PATCH', templatesUrl(`/${id}`), { title: 'Dryer' })),
    ).toEqual([409, 'CannotUpdateInactiveTaskTemplate']);
    // Its title stays taken while it is off, in any letters.
    expect(
      answer(
        await call(MANAGER, 'POST', templatesUrl(), { ...dryer, title: 'hair dryer to the ROOM' }),
      ),
    ).toEqual([409, 'TaskTemplateTitleAlreadyExists']);
    expect(
      answer(await call(MANAGER, 'PATCH', templatesUrl(`/${towels}`), { title: 'Call a TAXI' })),
    ).toEqual([409, 'TaskTemplateTitleAlreadyExists']);

    const on = await call(MANAGER, 'POST', templatesUrl(`/${id}/reactivate`), {
      reason: 'Asked for again',
    });
    expect([on.status, on.body.isActive, on.body.deactivatedAt]).toEqual([200, true, null]);
    expect((await add(RECEPTION, { templateId: id })).status).toBe(201);
  });

  it('are not the reception’s to change, nor another venue’s or tenant’s', async () => {
    const writes: ['POST' | 'PATCH', string][] = [
      ['POST', templatesUrl()],
      ['PATCH', templatesUrl(`/${towels}`)],
      ['POST', templatesUrl(`/${towels}/deactivate`)],
      ['POST', templatesUrl(`/${towels}/reactivate`)],
    ];
    for (const userId of [RECEPTION, JASNA]) {
      for (const [method, url] of writes) {
        const res = await call(userId, method, url, method === 'PATCH' ? { title: 'Mine' } : dryer);
        expect([url, res.status, res.body.error, res.body.permission]).toEqual([
          url,
          403,
          'not_permitted',
          'tasks.setup',
        ]);
      }
    }
    expect(await offered()).toContain('Extra towels');

    const elsewhere = await call(OWNER, 'POST', U(cafe, 'tasks/templates'), dryer);
    expect([elsewhere.status, elsewhere.body.error]).toEqual([403, 'module_not_enabled']);
    expect((await call(OUTSIDER, 'POST', templatesUrl(), dryer)).status).toBe(404);
    expect(
      answer(await call(OWNER, 'PATCH', templatesUrl(`/${MISSING_UUID}`), { title: 'None' })),
    ).toEqual([404, 'task_template_not_found']);
    expect(answer(await call(OWNER, 'POST', templatesUrl(`/${MISSING_UUID}/deactivate`)))).toEqual([
      404,
      'task_template_not_found',
    ]);
  });

  it('refuse what is malformed', async () => {
    const bodies: Json[] = [
      { ...dryer, title: '   ' },
      { ...dryer, title: 'x'.repeat(81) },
      { ...dryer, department: 'garden' },
      { ...dryer, priority: 'now' },
      { ...dryer, dueInMinutes: 0 },
      { ...dryer, sortOrder: -1 },
      { ...dryer, businessUnitId: cafe },
      { title: 'Only a title' },
    ];
    for (const body of bodies) {
      expect([body, ...answer(await call(OWNER, 'POST', templatesUrl(), body))]).toEqual([
        body,
        400,
        'invalid_body',
      ]);
    }
    expect(
      answer(await call(OWNER, 'PATCH', templatesUrl(`/${towels}`), { isActive: false })),
    ).toEqual([400, 'invalid_body']);
    expect(answer(await call(OWNER, 'PATCH', templatesUrl('/nope'), { title: 'x' }))).toEqual([
      400,
      'invalid_task_template_id',
    ]);
    expect(
      answer(await call(OWNER, 'POST', templatesUrl(`/${towels}/deactivate`), { why: 'x' })),
    ).toEqual([400, 'invalid_body']);
    expect(answer(await call(OWNER, 'GET', templatesUrl('?includeInactive=maybe')))).toEqual([
      400,
      'invalid_query',
    ]);
    expect(await offered()).toContain('Extra towels');
  });
});
