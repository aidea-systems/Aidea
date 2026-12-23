import { randomUUID } from 'node:crypto';
import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Accommodation through HTTP, on the real module registry and the real
 * presets: setting up a hotel's rooms and taking reservations for them.
 * Every fixture is built through the API, the way a client would.
 *
 * The rules themselves are tested in packages/accommodation; this file
 * is about the routes: the guard, validation, status codes and what is
 * sent back.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000bf01';
const TENANT_B = '00000000-0000-0000-0000-00000000bf02';
const USER_A = '00000000-0000-0000-0000-0000000bf0a1';
const USER_B = '00000000-0000-0000-0000-0000000bf0a2';

const OIB_COMPANY = '18683136487';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

// Ten in the morning in Zagreb on 10 December 2026. The app's clock is this, fixed.
const NOW = new Date('2026-12-10T09:00:00.000Z');
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json };

/** What `beforeEach` builds: a hotel with two doubles and a rate plan, and a cafe. */
let legalEntity: string;
let hotel: string;
let cafe: string;
let double: string;
let room101: string;
let room102: string;
let flexible: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'stay_guests',
      'stay_invoices',
      'stay_bill_lines',
      'stay_charges',
      'accommodation_bill_settings',
      'minibar_checks',
      'minibar_items',
      'found_items',
      'housekeeping_tasks',
      'room_reservations',
      'rooms',
      'room_rate_plans',
      'room_types',
      'receipt_taxes',
      'receipt_lines',
      'receipts',
      'till_cash_movements',
      'till_shifts',
      'till_register_years',
      'till_registers',
      'till_settings',
      'transaction_legs',
      'transactions',
      'user_profiles',
      'staff_sessions',
      'staff_business_units',
      'staff_members',
      'business_unit_modules',
      'business_units',
      'cash_registers',
      'business_premises',
      'tax_classes',
      'periods',
      'accounts',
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
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  token: string,
  url: string,
  payload?: Json,
  staffSession?: string,
): Promise<Answer> {
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      ...(staffSession === undefined ? {} : { 'x-staff-session': staffSession }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.body === '' ? {} : (res.json() as Json) };
}

async function created(url: string, payload: Json): Promise<Json> {
  const res = await call('POST', tokenA, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

const rooms = (unitId: string, rest: string) =>
  `/v1/business-units/${unitId}/accommodation/${rest}`;
const get = (rest: string) => call('GET', tokenA, rooms(hotel, rest));
const post = (rest: string, body: Json = {}) => call('POST', tokenA, rooms(hotel, rest), body);

const stay = (overrides: Json = {}): Json => ({
  clientRequestId: randomUUID(),
  guestName: 'Ana Anić',
  adults: 2,
  roomTypeId: double,
  arrival: '2026-12-12',
  departure: '2026-12-14',
  ratePlanId: flexible,
  ...overrides,
});

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp({ clock: () => NOW }));
  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Accommodation API Test Tenant A' },
      { id: TENANT_B, name: 'Accommodation API Test Tenant B' },
    ])
    .onConflictDoNothing();
  for (const row of [
    { userId: USER_A, tenantId: TENANT_A, roles: ['owner'], isActive: true },
    { userId: USER_B, tenantId: TENANT_B, roles: ['owner'], isActive: true },
  ]) {
    await serviceDb
      .insert(userTenantAccess)
      .values(row)
      .onConflictDoUpdate({
        target: [userTenantAccess.userId, userTenantAccess.tenantId],
        set: { roles: row.roles, isActive: row.isActive },
      });
    await ensureOwnerAtGroup(serviceDb, row);
  }
  await app.ready();
  tokenA = await signTestJwt(USER_A);
  tokenB = await signTestJwt(USER_B);
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
  const legalEntityId = String(
    (await created('/v1/legal-entities', { name: 'Hotels API Co', oib: OIB_COMPANY })).id,
  );
  legalEntity = legalEntityId;
  // A hotel's preset switches accommodation on; a cafe's does not.
  hotel = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Hotel', industry: 'hotel' })).id,
  );
  cafe = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Caffe bar', industry: 'cafe' }))
      .id,
  );
  double = String(
    (
      await created(rooms(hotel, 'room-types'), {
        name: 'Double',
        capacity: 2,
        rate: { amount: 11800, currency: 'EUR' },
      })
    ).id,
  );
  room101 = String(
    (await created(rooms(hotel, 'rooms'), { roomTypeId: double, number: '101', floor: 1 })).id,
  );
  room102 = String(
    (await created(rooms(hotel, 'rooms'), { roomTypeId: double, number: '102', floor: 1 })).id,
  );
  flexible = String((await created(rooms(hotel, 'rate-plans'), { name: 'Flexible rate' })).id);
});

describe('accommodation behind its switch', () => {
  it('answers only for a venue that has it on, and only to its own tenant', async () => {
    expect((await get('room-board')).status).toBe(200);

    const off = await call('GET', tokenA, rooms(cafe, 'room-board'));
    expect([off.status, off.body.error, off.body.moduleKey]).toEqual([
      403,
      'module_not_enabled',
      'accommodation',
    ]);
    expect((await call('GET', tokenA, rooms(MISSING_UUID, 'room-board'))).status).toBe(404);
    expect((await call('GET', tokenB, rooms(hotel, 'reservations'))).status).toBe(404);
  });

  it('keeps rooms and reservations while switched off', async () => {
    const made = await post('reservations', stay());
    expect(made.status).toBe(201);

    const switchUrl = (action: string) =>
      `/v1/business-units/${hotel}/modules/accommodation/${action}`;
    expect((await call('POST', tokenA, switchUrl('disable'), {})).status).toBe(200);
    for (const [method, rest, body] of [
      ['GET', 'reservations', undefined],
      ['GET', `reservations/${made.body.id}`, undefined],
      ['POST', 'reservations', stay()],
      ['POST', `reservations/${made.body.id}/cancel`, {}],
      ['GET', 'room-types', undefined],
    ] as const) {
      const refused = await call(method, tokenA, rooms(hotel, rest), body);
      expect([refused.status, refused.body.error], `${method} ${rest}`).toEqual([
        403,
        'module_not_enabled',
      ]);
    }
    expect((await call('POST', tokenA, switchUrl('enable'), {})).status).toBe(200);
    const back = await get(`reservations/${made.body.id}`);
    expect([back.status, back.body.status, back.body.roomNumber]).toEqual([200, 'booked', '101']);
  });
});

describe('setting up what a hotel lets', () => {
  it('creates room types, rooms and rate plans, lists them and changes them', async () => {
    const family = await created(rooms(hotel, 'room-types'), {
      name: '  Family ',
      capacity: 4,
      rate: { amount: 19800, currency: 'EUR' },
      sortOrder: 2,
    });
    expect(family).toMatchObject({
      name: 'Family',
      capacity: 4,
      rate: { amount: 19800, currency: 'EUR' },
      sortOrder: 2,
      isActive: true,
    });
    await created(rooms(hotel, 'rooms'), { roomTypeId: family.id, number: '201', floor: 2 });
    const halfBoard = await created(rooms(hotel, 'rate-plans'), {
      name: 'Half board',
      includes: 'Breakfast and dinner',
      adjustmentBp: 2200,
    });
    expect(halfBoard).toMatchObject({ adjustmentBp: 2200, includes: 'Breakfast and dinner' });

    const types = await get('room-types');
    expect((types.body.roomTypes as Json[]).map((t) => t.name)).toEqual(['Double', 'Family']);
    expect(types.body.nextCursor).toBeNull();
    const ofFamily = await get(`rooms?roomTypeId=${family.id}`);
    expect((ofFamily.body.rooms as Json[]).map((r) => r.number)).toEqual(['201']);
    const firstRoom = await get('rooms?limit=1');
    expect((firstRoom.body.rooms as Json[]).map((r) => r.number)).toEqual(['101']);
    const nextRoom = await get(`rooms?limit=1&cursor=${firstRoom.body.nextCursor}`);
    expect((nextRoom.body.rooms as Json[]).map((r) => r.number)).toEqual(['102']);

    const dearer = await call('PATCH', tokenA, rooms(hotel, `room-types/${double}`), {
      rate: { amount: 12500, currency: 'EUR' },
    });
    expect([dearer.status, dearer.body.rate]).toEqual([200, { amount: 12500, currency: 'EUR' }]);
    const renumbered = await call('PATCH', tokenA, rooms(hotel, `rooms/${room102}`), {
      number: '102A',
    });
    expect([renumbered.status, renumbered.body.number]).toEqual([200, '102A']);
    const cleared = await call('PATCH', tokenA, rooms(hotel, `rate-plans/${halfBoard.id}`), {
      includes: null,
      adjustmentBp: -500,
    });
    expect([cleared.body.includes, cleared.body.adjustmentBp]).toEqual([null, -500]);

    const options = await get('booking-options');
    expect((options.body.roomTypes as Json[]).map((t) => t.name)).toEqual(['Double', 'Family']);
    expect((options.body.ratePlans as Json[]).map((p) => p.name)).toEqual([
      'Flexible rate',
      'Half board',
    ]);
    expect(options.body.channels).toContain('Walk-in');
  });

  it('refuses what is malformed, missing or taken', async () => {
    const type = (body: Json) => post('room-types', body);
    const price = { amount: 100, currency: 'EUR' };
    expect((await type({ name: 'X', capacity: 2 })).body.error).toBe('invalid_body');
    expect((await type({ name: 'X', capacity: 0, rate: price })).body.error).toBe('invalid_body');
    expect(
      (await type({ name: 'X', capacity: 2, rate: { amount: 1.5, currency: 'EUR' } })).status,
    ).toBe(400);
    expect(
      (await type({ name: 'X', capacity: 2, rate: { amount: -1, currency: 'EUR' } })).status,
    ).toBe(400);
    expect(
      (await type({ name: 'X', capacity: 2, rate: { amount: 1, currency: 'eur' } })).body.error,
    ).toBe('invalid_currency');
    expect(await type({ name: 'double', capacity: 2, rate: price })).toMatchObject({
      status: 409,
      body: { error: 'RoomTypeNameAlreadyExists' },
    });

    expect(await post('rooms', { roomTypeId: double, number: '101', floor: 3 })).toMatchObject({
      status: 409,
      body: { error: 'RoomNumberAlreadyExists' },
    });
    expect(await post('rooms', { roomTypeId: MISSING_UUID, number: '9', floor: 1 })).toMatchObject({
      status: 404,
      body: { error: 'room_type_not_found' },
    });
    expect((await post('rooms', { roomTypeId: 'x', number: '9', floor: 1 })).body.error).toBe(
      'invalid_room_type_id',
    );
    // A room's type cannot be changed.
    expect(
      (await call('PATCH', tokenA, rooms(hotel, `rooms/${room101}`), { roomTypeId: double })).body
        .error,
    ).toBe('invalid_body');
    expect((await post('rate-plans', { name: 'Y', adjustmentBp: 30001 })).body.error).toBe(
      'invalid_body',
    );
    expect(await post(`room-types/${double}/deactivate`)).toMatchObject({
      status: 409,
      body: { error: 'RoomTypeHasActiveRooms', activeRooms: 2 },
    });
    expect((await call('PATCH', tokenA, rooms(hotel, 'rooms/not-a-uuid'), {})).body.error).toBe(
      'invalid_room_id',
    );
    expect((await get('room-types?cursor=garbage')).body.error).toBe('invalid_cursor');
    expect((await get('rooms?roomTypeId=nope')).body.error).toBe('invalid_query');
  });
});

describe('reservations', () => {
  it('makes one, repeats it safely, and answers with the room and the price', async () => {
    const request = stay({
      guestEmail: 'ana@example.com',
      children: 0,
      channel: 'Direct website',
      requests: ' Quiet room ',
    });
    const made = await post('reservations', request);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      repeated: false,
      code: 'R-00001',
      number: 1,
      guestName: 'Ana Anić',
      guestEmail: 'ana@example.com',
      guestPhone: null,
      adults: 2,
      children: 0,
      roomTypeId: double,
      roomTypeName: 'Double',
      roomId: room101,
      roomNumber: '101',
      arrival: '2026-12-12',
      departure: '2026-12-14',
      nights: 2,
      ratePlanName: 'Flexible rate',
      rate: { amount: 11800, currency: 'EUR' },
      channel: 'Direct website',
      requests: 'Quiet room',
      status: 'booked',
      createdBy: USER_A,
      history: [{ status: 'booked', at: NOW.toISOString(), by: USER_A, note: null }],
    });

    const again = await post('reservations', request);
    expect([again.status, again.body.repeated, again.body.id]).toEqual([200, true, made.body.id]);

    const read = await get(`reservations/${made.body.id}`);
    expect([read.status, read.body.code]).toEqual([200, 'R-00001']);
    expect((await get(`reservations/${MISSING_UUID}`)).status).toBe(404);

    // Taken with the guest's word already given.
    const confirmed = await post('reservations', stay({ status: 'confirmed' }));
    expect([confirmed.status, confirmed.body.status]).toEqual([201, 'confirmed']);
    expect((await post('reservations', stay({ status: 'cancelled' }))).body.error).toBe(
      'invalid_body',
    );
  });

  it('refuses a request that is malformed, carries a price, or cannot be a stay', async () => {
    const bad = async (overrides: Json) => (await post('reservations', stay(overrides))).body.error;
    expect(await bad({ rate: { amount: 1, currency: 'EUR' } })).toBe('invalid_body');
    expect(await bad({ guestName: '  ' })).toBe('invalid_body');
    expect(await bad({ adults: 0 })).toBe('invalid_body');
    expect(await bad({ arrival: '2026-02-30' })).toBe('invalid_body');
    expect(await bad({ clientRequestId: 'x' })).toBe('invalid_client_request_id');
    expect(await bad({ roomTypeId: 'x' })).toBe('invalid_room_type_id');
    expect(await bad({ roomId: 'x' })).toBe('invalid_room_id');
    expect(await bad({ ratePlanId: 'x' })).toBe('invalid_rate_plan_id');

    expect(await post('reservations', stay({ departure: '2026-12-12' }))).toMatchObject({
      status: 400,
      body: { error: 'InvalidDates', reason: 'departure_not_after_arrival' },
    });
    expect(
      await post('reservations', stay({ arrival: '2026-12-09', departure: '2026-12-11' })),
    ).toEqual({
      status: 409,
      body: {
        error: 'ArrivalInThePast',
        kind: 'ArrivalInThePast',
        arrival: '2026-12-09',
        today: '2026-12-10',
      },
    });
    expect(await post('reservations', stay({ adults: 2, children: 1 }))).toMatchObject({
      status: 409,
      body: { error: 'TooManyGuests', capacity: 2 },
    });
    expect(await post('reservations', stay({ roomTypeId: MISSING_UUID }))).toMatchObject({
      status: 404,
      body: { error: 'room_type_not_found' },
    });
    expect(((await get('reservations')).body.reservations as Json[]).length).toBe(0);
  });

  it('holds no room twice, lists what touches a range, and moves and cancels', async () => {
    const first = await post('reservations', stay());
    const second = await post('reservations', stay({ guestName: 'Ivo Ivić' }));
    expect([first.body.roomNumber, second.body.roomNumber]).toEqual(['101', '102']);

    // Both doubles are held for the 12th and 13th.
    const third = await post('reservations', stay({ guestName: 'Treći' }));
    expect([third.status, third.body.error, third.body.roomTypeId]).toEqual([
      409,
      'NoRoomFree',
      double,
    ]);
    expect(await post('reservations', stay({ roomId: room101 }))).toMatchObject({
      status: 409,
      body: { error: 'RoomNotFree' },
    });
    const later = await post(
      'reservations',
      stay({ guestName: 'Kasniji', arrival: '2026-12-14', departure: '2026-12-15' }),
    );
    expect([later.status, later.body.roomNumber]).toEqual([201, '101']);

    // Two of these arrive on the same day, and the list orders such a
    // pair by id; the names are compared in alphabetical order.
    const names = async (query: string) =>
      ((await get(`reservations${query}`)).body.reservations as Json[])
        .map((r) => String(r.guestName))
        .sort((a, b) => a.localeCompare(b, 'hr'));
    expect(await names('')).toEqual(['Ana Anić', 'Ivo Ivić', 'Kasniji']);
    expect(await names('?from=2026-12-15')).toEqual(['Kasniji']);
    expect(await names('?to=2026-12-13')).toEqual(['Ana Anić', 'Ivo Ivić']);
    expect((await get('reservations?status=gone')).body.error).toBe('invalid_status');
    expect((await get('reservations?from=2026-12-15&to=2026-12-14')).body.error).toBe(
      'invalid_range',
    );
    expect((await get('reservations?from=15.12.2026')).body.error).toBe('invalid_query');

    const confirmed = await post(`reservations/${first.body.id}/confirm`);
    expect([confirmed.status, confirmed.body.status]).toEqual([200, 'confirmed']);

    // Nothing else of the type is free for its nights.
    const choices = await get(`reservations/${first.body.id}/room-choices`);
    expect((choices.body.rooms as Json[]).map((r) => [r.number, r.held])).toEqual([['101', true]]);
    expect(await post(`reservations/${first.body.id}/room`, { roomId: room102 })).toMatchObject({
      status: 409,
      body: { error: 'RoomNotFree' },
    });

    const tooEarly = await post(`reservations/${second.body.id}/no-show`);
    expect(tooEarly).toEqual({
      status: 409,
      body: {
        error: 'TooEarlyForNoShow',
        kind: 'TooEarlyForNoShow',
        id: second.body.id,
        arrival: '2026-12-12',
        today: '2026-12-10',
      },
    });
    const cancelled = await post(`reservations/${second.body.id}/cancel`, {
      note: ' Javio se telefonom ',
    });
    expect([cancelled.status, cancelled.body.status]).toEqual([200, 'cancelled']);
    expect((cancelled.body.history as Json[]).at(-1)).toMatchObject({
      status: 'cancelled',
      by: USER_A,
      note: 'Javio se telefonom',
    });
    expect(await post(`reservations/${second.body.id}/confirm`)).toMatchObject({
      status: 409,
      body: { error: 'StatusChangeNotAllowed', status: 'cancelled' },
    });
    expect(await names('?status=booked,confirmed')).toEqual(['Ana Anić', 'Kasniji']);

    // Room 102 is free again: the first reservation can move to it.
    const moved = await post(`reservations/${first.body.id}/room`, { roomId: room102 });
    expect([moved.status, moved.body.roomNumber]).toEqual([200, '102']);
    expect((await post(`reservations/${first.body.id}/room`, { roomId: 'x' })).body.error).toBe(
      'invalid_room_id',
    );
    expect((await post(`reservations/${first.body.id}/cancel`, { reason: 'x' })).body.error).toBe(
      'invalid_body',
    );
  });

  it('shows the rooms with the status of each and who is due into it', async () => {
    await post(
      'reservations',
      stay({ guestName: 'Večeras', arrival: '2026-12-10', departure: '2026-12-11' }),
    );
    await post(
      'reservations',
      stay({ guestName: 'Sutra', arrival: '2026-12-11', departure: '2026-12-13', roomId: room101 }),
    );

    const board = await get('room-board');
    expect(board.status).toBe(200);
    expect(board.body.today).toBe('2026-12-10');
    expect(board.body.rooms).toEqual([
      {
        id: room101,
        number: '101',
        floor: 1,
        roomTypeId: double,
        roomTypeName: 'Double',
        isActive: true,
        // Held, and nobody checked in: a reservation does not occupy a room.
        status: 'clean',
        housekeepingStatus: 'clean',
        outOfOrder: null,
        guest: null,
        next: expect.objectContaining({
          code: 'R-00001',
          guestName: 'Večeras',
          arrival: '2026-12-10',
          departure: '2026-12-11',
          status: 'booked',
        }),
      },
      expect.objectContaining({ number: '102', status: 'clean', guest: null, next: null }),
    ]);
  });
});

describe('the hotel’s day', () => {
  it('counts tonight from the books, with no room revenue for a hotel without bill settings', async () => {
    await created(
      rooms(hotel, 'reservations'),
      stay({ arrival: '2026-12-10', departure: '2026-12-12' }),
    );
    const day = await get('today');
    expect(day.status).toBe(200);
    expect(day.body).toMatchObject({
      today: '2026-12-10',
      tonight: { roomsSold: 1, available: 2, roomRevenue: null },
      lastNight: { roomsSold: 0, available: 2, roomRevenue: null },
      arrivals: { arrived: 0, expected: 1 },
      departures: { departed: 0, due: 0 },
      inHouse: { guests: 0, rooms: 0 },
      housekeeping: { total: 0 },
    });
    expect(day.body.roomsByStatus).toContainEqual({ status: 'clean', count: 2 });
    // No guest's name is in it.
    expect(JSON.stringify(day.body)).not.toContain('Ana Anić');
  });
});

describe('the hotel’s revenue', () => {
  it('answers the last 28 nights by default, with the books ahead and the plans, and refuses another period', async () => {
    await created(
      rooms(hotel, 'reservations'),
      stay({ arrival: '2026-12-10', departure: '2026-12-12' }),
    );
    const report = await get('revenue');
    expect(report.status).toBe(200);
    expect(report.body.period).toEqual({
      from: '2026-11-12',
      to: '2026-12-09',
      previousFrom: '2026-10-15',
      previousTo: '2026-11-11',
    });
    expect((report.body.nights as Json[]).length).toBe(28);
    expect(report.body.current).toEqual({ roomsSold: 0, available: 56, roomRevenue: null });
    // This week holds the booking: two nights on the books, made today.
    expect((report.body.pace as Json[])[0]).toMatchObject({
      onBooks: 2,
      pickup: 2,
      roomRevenue: null,
    });
    expect((report.body.ratePlans as Json[]).map((plan) => plan.name)).toContain('Flexible rate');
    expect((await get('revenue?nights=7')).body.nights).toHaveLength(7);
    expect((await get('revenue?nights=30')).body.error).toBe('invalid_query');
  });
});

describe('arrivals and departures', () => {
  const today = (overrides: Json = {}) =>
    stay({ arrival: '2026-12-10', departure: '2026-12-12', ...overrides });
  const reservationId = async (overrides: Json = {}) =>
    String((await created(rooms(hotel, 'reservations'), today(overrides))).id);

  it('takes a guest through the day: due, in the house, gone, and the room cleaned', async () => {
    const id = await reservationId();

    const morning = await get('front-desk');
    expect(morning.status).toBe(200);
    expect(morning.body).toMatchObject({
      today: '2026-12-10',
      arrivals: [{ id, guestName: 'Ana Anić', roomNumber: '101', status: 'booked' }],
      inHouse: [],
      departures: [],
      checkedInToday: 0,
      checkedOutToday: 0,
      rooms: { total: 2, ready: 2, occupied: 0, outOfOrder: 0 },
    });

    const choices = await get(`reservations/${id}/room-choices`);
    expect(choices.body.rooms).toEqual([
      expect.objectContaining({ number: '101', held: true, status: 'clean', ready: true }),
      expect.objectContaining({ number: '102', held: false, status: 'clean', ready: true }),
    ]);

    const arrived = await post(`reservations/${id}/check-in`, { note: '  Extra key  ' });
    expect(arrived.status).toBe(200);
    expect(arrived.body).toMatchObject({
      id,
      status: 'in-house',
      roomNumber: '101',
      checkedInAt: NOW.toISOString(),
      checkedOutAt: null,
    });
    expect((arrived.body.history as Json[]).at(-1)).toEqual({
      status: 'in-house',
      at: NOW.toISOString(),
      by: USER_A,
      note: 'Extra key',
    });
    // Asked again, the same answer and nothing new.
    const again = await post(`reservations/${id}/check-in`);
    expect(again.status).toBe(200);
    expect(again.body.history).toHaveLength(2);

    const occupied = await get(`room-board/${room101}`);
    expect(occupied.body).toMatchObject({
      today: '2026-12-10',
      room: {
        number: '101',
        status: 'occupied',
        housekeepingStatus: 'clean',
        guest: { reservationId: id, guestName: 'Ana Anić', status: 'in-house' },
        next: null,
      },
      stays: [{ reservationId: id, code: 'R-00001', arrival: '2026-12-10', status: 'in-house' }],
    });
    expect((await get('front-desk')).body).toMatchObject({
      arrivals: [],
      inHouse: [{ id }],
      checkedInToday: 1,
      rooms: { total: 2, ready: 1, occupied: 1, outOfOrder: 0 },
    });
    // A guest in the house is not cancelled.
    expect((await post(`reservations/${id}/cancel`)).body).toMatchObject({
      error: 'StatusChangeNotAllowed',
      status: 'in-house',
    });

    const left = await post(`reservations/${id}/check-out`, { note: 'Paid at the desk' });
    expect(left.status).toBe(200);
    expect(left.body).toMatchObject({ status: 'checked-out', checkedOutAt: NOW.toISOString() });
    expect((await get(`room-board/${room101}`)).body.room).toMatchObject({
      status: 'dirty',
      guest: null,
    });

    const cleaned = await post(`rooms/${room101}/housekeeping-status`, { status: 'clean' });
    expect(cleaned.status).toBe(200);
    expect(cleaned.body).toMatchObject({
      id: room101,
      status: 'clean',
      housekeepingStatus: 'clean',
    });
    expect((await get('front-desk')).body).toMatchObject({
      inHouse: [],
      checkedInToday: 1,
      checkedOutToday: 1,
      rooms: { total: 2, ready: 2, occupied: 0, outOfOrder: 0 },
    });
  });

  it('refuses a check-in that cannot be, and says why in a shape a screen can use', async () => {
    const tomorrow = await reservationId({ arrival: '2026-12-11', departure: '2026-12-12' });
    const early = await post(`reservations/${tomorrow}/check-in`);
    expect(early.status).toBe(409);
    expect(early.body).toEqual({
      error: 'TooEarlyForCheckIn',
      kind: 'TooEarlyForCheckIn',
      id: tomorrow,
      arrival: '2026-12-11',
      today: '2026-12-10',
    });

    const id = await reservationId({ roomId: room102 });
    await post(`rooms/${room102}/housekeeping-status`, { status: 'dirty' });
    const dirty = await post(`reservations/${id}/check-in`);
    expect(dirty.status).toBe(409);
    expect(dirty.body).toMatchObject({
      error: 'RoomNotReady',
      id: room102,
      number: '102',
      housekeepingStatus: 'dirty',
    });
    // Another room of the type, named at the desk.
    const elsewhere = await post(`reservations/${id}/check-in`, { roomId: room101 });
    expect(elsewhere.body).toMatchObject({ error: 'RoomNotFree', id: room101 });

    const missing = await post(`reservations/${MISSING_UUID}/check-in`);
    expect([missing.status, missing.body.error]).toEqual([404, 'reservation_not_found']);
    expect((await post(`reservations/${id}/check-out`)).body).toMatchObject({
      error: 'StatusChangeNotAllowed',
      status: 'booked',
    });

    const malformed = async (rest: string, body: Json) => {
      const res = await post(rest, body);
      return [res.status, res.body.error];
    };
    expect(await malformed(`reservations/${id}/check-in`, { roomId: 5 })).toEqual([
      400,
      'invalid_body',
    ]);
    expect(await malformed(`reservations/${id}/check-in`, { roomId: 'not-an-id' })).toEqual([
      400,
      'invalid_room_id',
    ]);
    expect(await malformed(`reservations/${id}/check-in`, { paid: true })).toEqual([
      400,
      'invalid_body',
    ]);
    // "Occupied" is not something anyone sets.
    expect(await malformed(`rooms/${room101}/housekeeping-status`, { status: 'occupied' })).toEqual(
      [400, 'invalid_body'],
    );
    expect(await malformed(`rooms/${room101}/out-of-order`, { reason: '   ' })).toEqual([
      400,
      'invalid_body',
    ]);
    expect(await malformed(`rooms/${MISSING_UUID}/out-of-order`, { reason: 'Leak' })).toEqual([
      404,
      'room_not_found',
    ]);
    expect((await get(`room-board/${MISSING_UUID}`)).status).toBe(404);
  });

  it('takes a room out of order by moving what holds it, or not at all', async () => {
    const first = await reservationId({ arrival: '2026-12-12', departure: '2026-12-14' });
    const out = await post(`rooms/${room101}/out-of-order`, { reason: '  Leak in the bathroom ' });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({
      room: expect.objectContaining({
        id: room101,
        status: 'out-of-order',
        outOfOrder: { since: NOW.toISOString(), reason: 'Leak in the bathroom', by: USER_A },
        next: null,
      }),
      moved: [{ reservationId: first, code: 'R-00001', toRoomNumber: '102' }],
    });
    expect((await get(`reservations/${first}`)).body.roomNumber).toBe('102');
    expect((await get('front-desk')).body.rooms).toEqual({
      total: 2,
      ready: 1,
      occupied: 0,
      outOfOrder: 1,
    });

    // Now 102 holds a reservation and the only other double is out of order.
    const stuck = await post(`rooms/${room102}/out-of-order`, { reason: 'Broken lock' });
    expect(stuck.status).toBe(409);
    expect(stuck.body).toEqual({
      error: 'RoomHoldsCannotMove',
      kind: 'RoomHoldsCannotMove',
      id: room102,
      number: '102',
      // Which reservations, by code and dates. No guest's name is in a refusal.
      reservations: [
        {
          id: first,
          number: 1,
          code: 'R-00001',
          arrival: '2026-12-12',
          departure: '2026-12-14',
        },
      ],
    });
    expect((await get(`room-board/${room102}`)).body.room).toMatchObject({ status: 'clean' });

    const back = await post(`rooms/${room101}/return-to-service`);
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ id: room101, status: 'dirty', outOfOrder: null });
  });

  it('is behind the switch like the rest', async () => {
    for (const rest of ['front-desk', `room-board/${room101}`]) {
      const off = await call('GET', tokenA, rooms(cafe, rest));
      expect([off.status, off.body.error]).toEqual([403, 'module_not_enabled']);
    }
    const other = await call('GET', tokenB, rooms(hotel, 'front-desk'));
    expect(other.status).toBe(404);
  });
});

describe('changing a stay', () => {
  const book = async (overrides: Json = {}) =>
    created(rooms(hotel, 'reservations'), stay(overrides));
  const dates = (id: string, body: Json) => post(`reservations/${id}/dates`, body);
  const patch = (id: string, body: Json) =>
    call('PATCH', tokenA, rooms(hotel, `reservations/${id}`), body);
  const answer = (a: Answer) => [a.status, a.body.error];

  it('lets a guest in the house stay longer, names what is in the way, and never moves the day they came', async () => {
    const ana = await book({ arrival: '2026-12-10', departure: '2026-12-12', roomId: room101 });
    const id = String(ana.id);
    expect((await post(`reservations/${id}/check-in`)).status).toBe(200);

    const longer = await dates(id, { departure: '2026-12-14' });
    expect(longer.status).toBe(200);
    expect(longer.body).toMatchObject({
      id,
      status: 'in-house',
      arrival: '2026-12-10',
      departure: '2026-12-14',
      nights: 4,
      roomNumber: '101',
      movedFromRoom: null,
      // The price of a night is the one the stay was made at.
      rate: ana.rate,
      changes: [
        {
          kind: 'dates',
          at: NOW.toISOString(),
          by: USER_A,
          from: { arrival: '2026-12-10', departure: '2026-12-12', room: '101' },
          to: { arrival: '2026-12-10', departure: '2026-12-14', room: '101' },
        },
      ],
    });
    // Asked again, or asked nothing: the stay as it is, and nothing more recorded.
    expect((await dates(id, { departure: '2026-12-14' })).body.changes).toHaveLength(1);
    expect((await dates(id, {})).body).toMatchObject({ departure: '2026-12-14' });

    // Someone else holds the room from the 14th.
    const borna = await book({
      guestName: 'Borna Babić',
      arrival: '2026-12-14',
      departure: '2026-12-16',
      roomId: room101,
    });
    const taken = await dates(id, { departure: '2026-12-15' });
    expect(taken.status).toBe(409);
    expect(taken.body).toEqual({
      error: 'StayRoomTaken',
      kind: 'StayRoomTaken',
      id: room101,
      number: '101',
      inTheWay: [
        {
          code: borna.code,
          number: borna.number,
          arrival: '2026-12-14',
          departure: '2026-12-16',
        },
      ],
    });
    expect(JSON.stringify(taken.body)).not.toContain('Babić');

    expect(answer(await dates(id, { arrival: '2026-12-11' }))).toEqual([
      409,
      'ArrivalFixedAfterCheckIn',
    ]);
    const past = await dates(id, { departure: '2026-12-09' });
    expect([past.status, past.body.error, past.body.reason]).toEqual([
      400,
      'InvalidDates',
      'departure_not_after_arrival',
    ]);
    expect((await get(`reservations/${id}`)).body).toMatchObject({ departure: '2026-12-14' });
  });

  it('moves a reservation that has not arrived, into another room of its type when its own is held', async () => {
    const ana = await book({ arrival: '2026-12-12', departure: '2026-12-14', roomId: room101 });
    const borna = await book({
      guestName: 'Borna Babić',
      arrival: '2026-12-16',
      departure: '2026-12-18',
      roomId: room101,
    });

    const moved = await dates(String(borna.id), { arrival: '2026-12-13', departure: '2026-12-15' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({
      arrival: '2026-12-13',
      departure: '2026-12-15',
      roomNumber: '102',
      movedFromRoom: '101',
    });

    // Both doubles are held on the 13th now.
    const cvita = await book({
      guestName: 'Cvita Car',
      arrival: '2026-12-20',
      departure: '2026-12-22',
    });
    expect(
      answer(await dates(String(cvita.id), { arrival: '2026-12-13', departure: '2026-12-14' })),
    ).toEqual([409, 'NoRoomFree']);
    const early = await dates(String(cvita.id), { arrival: '2026-12-09' });
    expect([early.status, early.body.error, early.body.arrival, early.body.today]).toEqual([
      409,
      'ArrivalInThePast',
      '2026-12-09',
      '2026-12-10',
    ]);
    const late = await dates(String(ana.id), { arrival: '2026-12-08', departure: '2026-12-10' });
    expect(answer(late)).toEqual([409, 'ArrivalInThePast']);

    // A reservation that was cancelled does not move.
    expect((await post(`reservations/${String(ana.id)}/cancel`)).status).toBe(200);
    const cancelled = await dates(String(ana.id), { departure: '2026-12-15' });
    expect([cancelled.status, cancelled.body.error, cancelled.body.status]).toEqual([
      409,
      'ReservationNotChangeable',
      'cancelled',
    ]);
  });

  it('corrects the guest: only what is sent, within the room, and says which fields changed', async () => {
    const ana = await book({ guestEmail: 'ana@example.com' });
    const id = String(ana.id);

    const corrected = await patch(id, {
      guestName: '  Ana Horvat  ',
      guestPhone: '+385 91 111 2222',
    });
    expect(corrected.status).toBe(200);
    expect(corrected.body).toMatchObject({
      guestName: 'Ana Horvat',
      guestPhone: '+385 91 111 2222',
      guestEmail: 'ana@example.com',
      adults: 2,
      changes: [
        { kind: 'guest', at: NOW.toISOString(), by: USER_A, fields: ['guestName', 'guestPhone'] },
      ],
    });
    // The history says that the guest was corrected, not what they were called.
    const kept = JSON.stringify(corrected.body.changes);
    for (const value of ['Anić', 'Horvat', '111 2222']) expect(kept).not.toContain(value);

    expect((await patch(id, { guestEmail: null })).body).toMatchObject({ guestEmail: null });
    // An empty body, and what is there already: the reservation as it is.
    const same = await patch(id, {});
    expect([same.status, (same.body.changes as Json[]).length]).toEqual([200, 2]);
    expect(((await patch(id, { adults: 2 })).body.changes as Json[]).length).toBe(2);

    const one = await patch(id, { adults: 1, children: 1 });
    expect(one.body).toMatchObject({ adults: 1, children: 1 });
    const tooMany = await patch(id, { adults: 3 });
    expect([tooMany.status, tooMany.body.error, tooMany.body.capacity]).toEqual([
      409,
      'TooManyGuests',
      2,
    ]);

    // What is not the guest's to correct is refused by the shape of the body.
    for (const body of [
      { adults: 0 },
      { guestName: '' },
      { arrival: '2026-12-13' },
      { rate: { amount: 1, currency: 'EUR' } },
      { roomTypeId: double },
      { guestPhone: 'x' },
    ]) {
      expect([JSON.stringify(body), ...answer(await patch(id, body))]).toEqual([
        JSON.stringify(body),
        400,
        'invalid_body',
      ]);
    }
    expect((await get(`reservations/${id}`)).body).toMatchObject({
      guestName: 'Ana Horvat',
      adults: 1,
    });
  });

  it('changes the note of a reservation after it is made, and says only that it changed', async () => {
    const ana = await book();
    const id = String(ana.id);
    expect(ana.requests).toBeNull();

    const noted = await patch(id, { requests: '  Arrives at 23:00. Feather allergy.  ' });
    expect(noted.status).toBe(200);
    expect(noted.body).toMatchObject({
      requests: 'Arrives at 23:00. Feather allergy.',
      guestName: ana.guestName,
      changes: [{ kind: 'guest', at: NOW.toISOString(), by: USER_A, fields: ['requests'] }],
    });
    // What the note says is on the reservation and not in its history.
    const kept = JSON.stringify(noted.body.changes);
    for (const value of ['23:00', 'Feather', 'allergy']) expect(kept).not.toContain(value);
    // The same note again changes nothing; the front desk's rows carry it.
    expect(
      ((await patch(id, { requests: 'Arrives at 23:00. Feather allergy.' })).body.changes as Json[])
        .length,
    ).toBe(1);

    const cleared = await patch(id, { requests: null });
    expect([cleared.status, cleared.body.requests]).toEqual([200, null]);
    expect((cleared.body.changes as Json[]).length).toBe(2);

    for (const body of [{ requests: '   ' }, { requests: 'x'.repeat(501) }, { requests: 5 }]) {
      const refused = await patch(id, body);
      expect([JSON.stringify(body).slice(0, 30), ...answer(refused)]).toEqual([
        JSON.stringify(body).slice(0, 30),
        400,
        'invalid_body',
      ]);
      // A refusal names the field and does not repeat what was typed.
      expect(JSON.stringify(refused.body)).not.toContain('xxxxx');
    }

    // Not on a stay that is over or was cancelled.
    expect((await post(`reservations/${id}/cancel`, {})).status).toBe(200);
    const late = await patch(id, { requests: 'Charger left behind' });
    expect([late.status, late.body.error, late.body.status]).toEqual([
      409,
      'ReservationNotChangeable',
      'cancelled',
    ]);
    expect((await get(`reservations/${id}`)).body.requests).toBeNull();
  });

  it('answers what is malformed or not there, and nothing to another tenant', async () => {
    const id = String((await book()).id);
    expect(answer(await dates(id, { departure: '2026-02-30' }))).toEqual([400, 'invalid_body']);
    expect(answer(await dates(id, { nights: 3 }))).toEqual([400, 'invalid_body']);
    expect(answer(await dates('nope', { departure: '2026-12-15' }))).toEqual([
      400,
      'invalid_reservation_id',
    ]);
    expect(answer(await dates(MISSING_UUID, { departure: '2026-12-15' }))).toEqual([
      404,
      'reservation_not_found',
    ]);
    expect(answer(await patch(MISSING_UUID, { adults: 1 }))).toEqual([
      404,
      'reservation_not_found',
    ]);
    expect(
      (
        await call('POST', tokenB, rooms(hotel, `reservations/${id}/dates`), {
          departure: '2026-12-15',
        })
      ).status,
    ).toBe(404);
    expect(
      (await call('PATCH', tokenB, rooms(hotel, `reservations/${id}`), { adults: 1 })).status,
    ).toBe(404);
    expect((await get(`reservations/${id}`)).body).toMatchObject({
      departure: '2026-12-14',
      adults: 2,
    });
  });
});

describe('housekeeping', () => {
  const tasks = async () => (await get('housekeeping')).body.tasks as Json[];
  const stepOn = (id: unknown, action: string, body: Json = {}) =>
    post(`housekeeping/tasks/${String(id)}/${action}`, body);
  const answer = async (res: Promise<Answer>) => {
    const { status, body } = await res;
    return [status, body.error];
  };
  /** A guest who came today and has left: room 101 is to clean. This venue keeps no bills. */
  const roomToClean = async () => {
    const id = String(
      (
        await created(
          rooms(hotel, 'reservations'),
          stay({ arrival: '2026-12-10', departure: '2026-12-12', roomId: room101 }),
        )
      ).id,
    );
    for (const action of ['check-in', 'check-out']) {
      const done = await post(`reservations/${id}/${action}`);
      if (done.status !== 200) throw new Error(`fixture ${action} answered ${done.status}`);
    }
    return id;
  };
  const person = async (name: string, businessUnitIds: string[]) =>
    String((await created('/v1/staff', { name, pin: '4821', businessUnitIds })).id);

  it('lists the room a guest has left, and takes its clean from given to inspected', async () => {
    const empty = await get('housekeeping');
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ today: '2026-12-10', tasks: [], staff: [] });

    const reservationId = await roomToClean();
    const mira = await person('Mira', [hotel]);

    const board = await get('housekeeping');
    expect(board.body.staff).toEqual([{ id: mira, name: 'Mira', open: 0, finished: 0 }]);
    expect(board.body.tasks).toEqual([
      expect.objectContaining({
        roomId: room101,
        roomNumber: '101',
        floor: 1,
        roomTypeName: 'Double',
        roomStatus: 'dirty',
        kind: 'checkout',
        status: 'pending',
        priority: false,
        reservationId,
        assigneeStaffMemberId: null,
        assigneeName: null,
        startedAt: null,
        completedAt: null,
        issue: null,
      }),
    ]);
    // The guest's name is not housekeeping's to see.
    expect(JSON.stringify(board.body)).not.toContain('Ana Anić');
    const id = (board.body.tasks as Json[])[0]?.id;

    const given = await stepOn(id, 'assign', { staffMemberId: mira });
    expect(given.status).toBe(200);
    expect(given.body).toMatchObject({ id, assigneeStaffMemberId: mira, assigneeName: 'Mira' });
    const begun = await stepOn(id, 'start');
    expect(begun.body).toMatchObject({ status: 'in-progress', startedAt: NOW.toISOString() });

    const finished = await stepOn(id, 'complete', { issue: '  A lamp does not work ' });
    expect(finished.status).toBe(200);
    expect(finished.body).toMatchObject({
      status: 'done',
      roomStatus: 'clean',
      completedAt: NOW.toISOString(),
      completedBy: USER_A,
      issue: 'A lamp does not work',
    });
    // The reception sees the room ready.
    const ready = (await get('room-board')).body.rooms as Json[];
    expect(ready.find((room) => room.id === room101)?.status).toBe('clean');

    const looked = await stepOn(id, 'inspect');
    expect(looked.body).toMatchObject({
      status: 'inspected',
      roomStatus: 'inspected',
      inspectedBy: USER_A,
    });
    expect((await get('housekeeping')).body.staff).toEqual([
      { id: mira, name: 'Mira', open: 0, finished: 1 },
    ]);
  });

  it('gives a linked user their own rooms, and only theirs to start and finish', async () => {
    const mine = () => get('housekeeping/mine');
    const myStep = (id: unknown, action: string, body: Json = {}) =>
      post(`housekeeping/mine/${String(id)}/${action}`, body);
    await roomToClean();
    const id = (await tasks())[0]?.id;
    const mira = await person('Mira', [hotel]);
    const sanja = await person('Sanja', [hotel]);
    await stepOn(id, 'assign', { staffMemberId: sanja });

    // Not linked to a staff member: nothing is theirs, and no step is theirs to take.
    expect((await mine()).body).toEqual({ today: '2026-12-10', staffMember: null, tasks: [] });
    expect(await answer(myStep(id, 'start'))).toEqual([409, 'not_linked_to_staff']);

    await serviceDb.execute(sql`
      insert into app.user_profiles (tenant_id, user_id, staff_member_id)
      values (${TENANT_A}::uuid, ${USER_A}::uuid, ${mira}::uuid)
    `);
    // Sanja's room is not Mira's: as if it were not there.
    expect((await mine()).body).toMatchObject({
      staffMember: { id: mira, name: 'Mira' },
      tasks: [],
    });
    expect(await answer(myStep(id, 'start'))).toEqual([404, 'housekeeping_task_not_found']);
    expect(await answer(myStep(id, 'complete'))).toEqual([404, 'housekeeping_task_not_found']);

    await stepOn(id, 'assign', { staffMemberId: mira });
    expect(((await mine()).body.tasks as Json[]).map((task) => task.roomNumber)).toEqual(['101']);
    expect((await myStep(id, 'start')).body).toMatchObject({ status: 'in-progress' });
    expect(await answer(myStep(id, 'complete', { issue: ' ' }))).toEqual([400, 'invalid_body']);
    const done = await myStep(id, 'complete', { issue: 'Mrlja na tepihu' });
    expect([done.status, done.body.status, done.body.roomStatus, done.body.completedBy]).toEqual([
      200,
      'done',
      'clean',
      USER_A,
    ]);
    expect(((await mine()).body.tasks as Json[]).map((task) => task.status)).toEqual(['done']);
  });

  it('finishes the task when the reception marks the room clean by hand', async () => {
    await roomToClean();
    const marked = await post(`rooms/${room101}/housekeeping-status`, { status: 'clean' });
    expect(marked.status).toBe(200);
    expect(await tasks()).toMatchObject([
      { roomNumber: '101', status: 'done', completedBy: USER_A, roomStatus: 'clean' },
    ]);
  });

  it('refuses what is malformed, missing or out of turn', async () => {
    await roomToClean();
    const id = (await tasks())[0]?.id;
    const stranger = await person('Stranac', [cafe]);

    expect(await answer(stepOn(id, 'assign', {}))).toEqual([400, 'invalid_body']);
    expect(await answer(stepOn(id, 'assign', { staffMemberId: 'nobody' }))).toEqual([
      400,
      'invalid_staff_member_id',
    ]);
    // Someone who works at another venue of the company is not given a room here.
    expect(await answer(stepOn(id, 'assign', { staffMemberId: stranger }))).toEqual([
      409,
      'StaffMemberNotAtVenue',
    ]);
    expect(await answer(stepOn(id, 'inspect'))).toEqual([409, 'HousekeepingTaskNotFinished']);
    expect(await answer(stepOn(id, 'complete', { issue: ' ' }))).toEqual([400, 'invalid_body']);
    expect(await answer(stepOn(id, 'complete', { minutes: 20 }))).toEqual([400, 'invalid_body']);
    expect(await answer(stepOn('nope', 'start'))).toEqual([400, 'invalid_housekeeping_task_id']);
    expect(await answer(stepOn(MISSING_UUID, 'start'))).toEqual([
      404,
      'housekeeping_task_not_found',
    ]);
    expect((await tasks())[0]).toMatchObject({ status: 'pending', assigneeStaffMemberId: null });

    await stepOn(id, 'complete');
    expect(await answer(stepOn(id, 'start'))).toEqual([409, 'HousekeepingTaskNotOpen']);
    expect(await answer(stepOn(id, 'assign', { staffMemberId: null }))).toEqual([
      409,
      'HousekeepingTaskNotOpen',
    ]);
  });

  it('is behind the switch and the tenant like the rest', async () => {
    await roomToClean();
    const id = (await tasks())[0]?.id;
    const off = await call('GET', tokenA, rooms(cafe, 'housekeeping'));
    expect([off.status, off.body.error]).toEqual([403, 'module_not_enabled']);
    expect((await call('GET', tokenB, rooms(hotel, 'housekeeping'))).status).toBe(404);
    const theirs = await call(
      'POST',
      tokenB,
      rooms(hotel, `housekeeping/tasks/${String(id)}/complete`),
      {},
    );
    expect(theirs.status).toBe(404);
    expect((await tasks())[0]?.status).toBe('pending');
  });
});

describe('the guest’s bill', () => {
  let accommodation: string;
  let drinks: string;

  const taxClass = async (name: string, vatRateBp: number, consumptionTaxRateBp = 0) =>
    String(
      (
        await created('/v1/tax-classes', {
          legalEntityId: legalEntity,
          name,
          vatRateBp,
          consumptionTaxRateBp,
        })
      ).id,
    );
  const settings = (overrides: Json = {}): Json => ({
    roomTaxClassId: accommodation,
    departmentTaxClasses: { minibar: drinks, bar: drinks },
    touristTax: { summer: 200, winter: 133, currency: 'EUR' },
    ...overrides,
  });
  const put = (body: Json) => call('PUT', tokenA, rooms(hotel, 'bill-settings'), body);
  /** A guest checked in today, two adults in a double at 118.00. */
  const guestInHouse = async () => {
    const id = String(
      (
        await created(
          rooms(hotel, 'reservations'),
          stay({ arrival: '2026-12-10', departure: '2026-12-12' }),
        )
      ).id,
    );
    const arrived = await post(`reservations/${id}/check-in`);
    if (arrived.status !== 200) throw new Error(`fixture check-in answered ${arrived.status}`);
    return id;
  };

  beforeEach(async () => {
    accommodation = await taxClass('Accommodation', 1300);
    drinks = await taxClass('Drinks', 2500, 300);
  });

  it('needs the venue’s settings, which are written whole and read back', async () => {
    const id = await guestInHouse();
    const missing = await get('bill-settings');
    expect([missing.status, missing.body.error]).toEqual([404, 'bill_settings_not_found']);
    const unset = await get(`reservations/${id}/bill`);
    expect(unset.status).toBe(409);
    expect(unset.body).toMatchObject({ error: 'BillNotSetUp', reason: 'no_settings' });

    const written = await put(settings());
    expect(written.status).toBe(200);
    expect(written.body).toMatchObject({
      businessUnitId: hotel,
      roomTaxClassId: accommodation,
      departmentTaxClasses: {
        minibar: drinks,
        restaurant: null,
        bar: drinks,
        laundry: null,
        other: null,
      },
      touristTax: { summer: 200, winter: 133, currency: 'EUR' },
    });
    expect((await get('bill-settings')).body).toMatchObject({ roomTaxClassId: accommodation });

    const refused = async (body: Json) => {
      const res = await put(body);
      return [res.status, res.body.error];
    };
    expect(await refused(settings({ roomTaxClassId: MISSING_UUID }))).toEqual([
      404,
      'tax_class_not_found',
    ]);
    expect(await refused(settings({ roomTaxClassId: 'not-an-id' }))).toEqual([
      400,
      'invalid_tax_class_id',
    ]);
    expect(
      await refused(settings({ touristTax: { summer: 200, winter: 133, currency: 'XXX' } })),
    ).toEqual([400, 'invalid_currency']);
    expect(
      await refused(settings({ touristTax: { summer: -1, winter: 133, currency: 'EUR' } })),
    ).toEqual([400, 'invalid_body']);
    expect(await refused(settings({ departmentTaxClasses: { spa: drinks } }))).toEqual([
      400,
      'invalid_body',
    ]);
    // A rate is no part of the settings: it belongs to the tax class.
    expect(await refused(settings({ vatRateBp: 1300 }))).toEqual([400, 'invalid_body']);
  });

  it('is worked out for a guest in the house, takes a charge, loses it again, and splits in two', async () => {
    await put(settings());
    const id = await guestInHouse();

    const first = await get(`reservations/${id}/bill`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      reservation: { id, guestName: 'Ana Anić', status: 'in-house' },
      today: '2026-12-10',
      currency: 'EUR',
      nights: 1,
      total: 12066,
      touristTax: 266,
      chargeableDepartments: ['minibar', 'bar'],
      byDepartment: [
        { department: 'room', amount: 11800 },
        { department: 'tourist-tax', amount: 266 },
      ],
    });
    expect(first.body.lines).toEqual([
      {
        key: 'night:2026-12-10',
        kind: 'night',
        date: '2026-12-10',
        department: 'room',
        description: null,
        amount: 11800,
        bill: 1,
        touristTax: null,
        chargeId: null,
        removesChargeId: null,
        reason: null,
        removed: false,
      },
      expect.objectContaining({
        key: 'tourist-tax:2026-12-10',
        kind: 'tourist-tax',
        amount: 266,
        touristTax: { parts: [{ unitAmount: 133, persons: 2, reduced: false }], exempt: [] },
      }),
    ]);
    // Nothing is paid yet: all of it is still to pay, and no invoice exists.
    expect(first.body).toMatchObject({ paid: 0, balance: 12066, invoices: [] });
    expect(first.body.bills).toEqual([
      {
        bill: 1,
        total: 12066,
        paid: 0,
        balance: 12066,
        invoice: null,
        touristTax: 266,
        taxes: [
          {
            vatRateBp: 1300,
            consumptionTaxRateBp: 0,
            gross: 11800,
            net: 10442,
            vat: 1358,
            consumptionTax: 0,
          },
        ],
      },
    ]);

    const clientRequestId = randomUUID();
    const charge = {
      clientRequestId,
      department: 'minibar',
      description: '  Two beers  ',
      amount: 1000,
    };
    const added = await post(`reservations/${id}/bill/charges`, charge);
    expect([added.status, added.body.repeated, added.body.total]).toEqual([201, false, 13066]);
    const line = (added.body.lines as Json[]).find((l) => l.kind === 'charge');
    expect(line).toMatchObject({
      department: 'minibar',
      description: 'Two beers',
      amount: 1000,
      date: '2026-12-10',
    });
    const again = await post(`reservations/${id}/bill/charges`, charge);
    expect([again.status, again.body.repeated, again.body.total]).toEqual([200, true, 13066]);

    const split = await post(`reservations/${id}/bill/split`, {
      lines: [String(line?.key)],
      bill: 2,
    });
    expect(split.status).toBe(200);
    expect((split.body.bills as Json[]).map((b) => [b.bill, b.total])).toEqual([
      [1, 12066],
      [2, 1000],
    ]);

    const removed = await post(`reservations/${id}/bill/charges/${String(line?.chargeId)}/remove`, {
      reason: 'Entered on the wrong room',
    });
    expect(removed.status).toBe(200);
    expect(removed.body.total).toBe(12066);
    expect((removed.body.lines as Json[]).filter((l) => l.chargeId !== null)).toEqual([
      expect.objectContaining({ kind: 'charge', amount: 1000, removed: true, bill: 2 }),
      expect.objectContaining({
        kind: 'removal',
        amount: -1000,
        bill: 2,
        reason: 'Entered on the wrong room',
        removesChargeId: line?.chargeId,
      }),
    ]);
    const twice = await post(`reservations/${id}/bill/charges/${String(line?.chargeId)}/remove`, {
      reason: 'Again',
    });
    expect([twice.status, twice.body.error]).toEqual([409, 'ChargeAlreadyRemoved']);
  });

  it('refuses what cannot go on a bill, and says why', async () => {
    await put(settings());
    const id = await guestInHouse();
    const waiting = String(
      (await created(rooms(hotel, 'reservations'), stay({ roomId: room102 }))).id,
    );
    const charge = (overrides: Json = {}): Json => ({
      clientRequestId: randomUUID(),
      department: 'minibar',
      description: 'Two beers',
      amount: 1000,
      ...overrides,
    });
    const answer = async (rest: string, body: Json) => {
      const res = await post(rest, body);
      return [res.status, res.body.error];
    };
    const charges = `reservations/${id}/bill/charges`;

    // Laundry has no tax class at this venue.
    expect(await answer(charges, charge({ department: 'laundry' }))).toEqual([
      409,
      'DepartmentNotSetUp',
    ]);
    expect(await answer(`reservations/${waiting}/bill/charges`, charge())).toEqual([
      409,
      'ChargeNotAllowed',
    ]);
    // A room night is not something a person adds.
    expect(await answer(charges, charge({ department: 'room' }))).toEqual([400, 'invalid_body']);
    expect(await answer(charges, charge({ amount: 0 }))).toEqual([400, 'invalid_body']);
    expect(await answer(charges, charge({ amount: 10.5 }))).toEqual([400, 'invalid_body']);
    expect(await answer(charges, charge({ description: 'x' }))).toEqual([400, 'invalid_body']);
    // No tax rate and no currency travel with a charge.
    expect(await answer(charges, charge({ vatRateBp: 2500 }))).toEqual([400, 'invalid_body']);
    expect(await answer(charges, charge({ clientRequestId: 'again' }))).toEqual([
      400,
      'invalid_client_request_id',
    ]);
    expect(await answer(`reservations/${MISSING_UUID}/bill/charges`, charge())).toEqual([
      404,
      'reservation_not_found',
    ]);

    expect(
      await answer(`reservations/${id}/bill/charges/${MISSING_UUID}/remove`, { reason: 'Why' }),
    ).toEqual([404, 'stay_charge_not_found']);
    expect(
      await answer(`reservations/${id}/bill/charges/${MISSING_UUID}/remove`, { reason: ' ' }),
    ).toEqual([400, 'invalid_body']);
    expect(await answer(`reservations/${id}/bill/charges/nope/remove`, { reason: 'Why' })).toEqual([
      400,
      'invalid_stay_charge_id',
    ]);

    const split = `reservations/${id}/bill/split`;
    expect(await answer(split, { lines: ['night:2026-12-25'], bill: 2 })).toEqual([
      409,
      'UnknownBillLine',
    ]);
    expect(await answer(split, { lines: ['room 101'], bill: 2 })).toEqual([400, 'invalid_body']);
    expect(await answer(split, { lines: [], bill: 2 })).toEqual([400, 'invalid_body']);
    expect(await answer(split, { lines: ['night:2026-12-10'], bill: 3 })).toEqual([
      400,
      'invalid_body',
    ]);
    expect((await get(`reservations/${id}/bill`)).body.total).toBe(12066);
  });

  it('is behind the switch and the tenant like the rest', async () => {
    await put(settings());
    const id = await guestInHouse();
    const off = await call('GET', tokenA, rooms(cafe, `reservations/${id}/bill`));
    expect([off.status, off.body.error]).toEqual([403, 'module_not_enabled']);
    expect((await call('GET', tokenB, rooms(hotel, `reservations/${id}/bill`))).status).toBe(404);
    expect((await call('GET', tokenB, rooms(hotel, 'bill-settings'))).status).toBe(404);
    expect((await call('GET', tokenB, rooms(hotel, 'unpaid-stays'))).status).toBe(404);
    const pay = await call('POST', tokenA, rooms(cafe, `reservations/${id}/bill/pay`), {});
    expect([pay.status, pay.body.error]).toEqual([403, 'module_not_enabled']);
  });

  describe('paid at the reception', () => {
    const PIN = '4821';
    const OIB_RECEPTIONIST = '34567890125';
    const till = (rest: string) => `/v1/business-units/${hotel}/till/${rest}`;
    let touristTaxAccount: string;
    let revenueAccount: string;
    let registerId: string;
    let receptionist: string;
    let session: string;

    /** The hotel's reception: accounts, the till's settings, a register, and a receptionist logged in. */
    beforeEach(async () => {
      const account = async (code: string, accountType: string) =>
        String(
          (
            await created('/v1/accounts', {
              legalEntityId: legalEntity,
              code,
              name: `Account ${code}`,
              accountType,
            })
          ).id,
        );
      const cash = await account('1000', 'asset');
      revenueAccount = await account('7500', 'revenue');
      touristTaxAccount = await account('2480', 'liability');
      const settingsOfTill = await call('PUT', tokenA, till('settings'), {
        revenueAccountId: revenueAccount,
        vatAccountId: await account('2400', 'liability'),
        consumptionTaxAccountId: await account('2410', 'liability'),
        cardReceivablesAccountId: await account('1200', 'asset'),
      });
      if (settingsOfTill.status !== 200) throw new Error('fixture: the till was not set up');
      const premises = await created('/v1/business-premises', {
        legalEntityId: legalEntity,
        code: 'POSL1',
        name: 'Hotel',
        address: { street: 'Obala 1', postalCode: '32000', city: 'Vukovar', country: 'HR' },
      });
      const cashRegister = await created('/v1/cash-registers', {
        businessPremisesId: premises.id,
        code: '1',
        name: 'Reception',
        currency: 'EUR',
        linkedAccountId: cash,
      });
      registerId = String(
        (await created(till('registers'), { cashRegisterId: cashRegister.id })).id,
      );
      receptionist = String(
        (
          await created('/v1/staff', {
            name: 'Marta',
            pin: PIN,
            oib: OIB_RECEPTIONIST,
            businessUnitIds: [hotel],
            permissions: ['cancel-receipts'],
          })
        ).id,
      );
      session = String(
        (await created(`/v1/business-units/${hotel}/staff/${receptionist}/sessions`, { pin: PIN }))
          .token,
      );
      const written = await put(settings({ touristTaxAccountId: touristTaxAccount }));
      if (written.status !== 200) throw new Error('fixture: the bill settings were not written');
    });

    const countIn = async () => {
      const opened = await call(
        'POST',
        tokenA,
        till(`registers/${registerId}/shifts`),
        { openingFloat: 10000 },
        session,
      );
      if (opened.status !== 201) throw new Error(`fixture: the shift answered ${opened.status}`);
    };
    const payment = (overrides: Json = {}): Json => ({
      clientRequestId: randomUUID(),
      bill: 1,
      paymentMethod: 'cash',
      tillRegisterId: registerId,
      ...overrides,
    });
    /** `staffSession: null` sends no staff session at all. */
    const pay = (id: string, body: Json = payment(), staffSession: string | null = session) =>
      call(
        'POST',
        tokenA,
        rooms(hotel, `reservations/${id}/bill/pay`),
        body,
        staffSession ?? undefined,
      );

    it('ends the stay with an invoice that is a receipt of the till, once', async () => {
      await countIn();
      const id = await guestInHouse();

      // A stay with something to pay is not ended by a plain check-out.
      const plain = await post(`reservations/${id}/check-out`);
      expect(plain.status).toBe(409);
      expect(plain.body).toMatchObject({
        error: 'BillNotSettled',
        owed: { amount: 12066, currency: 'EUR' },
      });

      const body = payment();
      const paid = await pay(id, body);
      expect(paid.status).toBe(201);
      expect(paid.body).toMatchObject({
        repeated: false,
        reservation: { id, status: 'checked-out' },
        total: 12066,
        paid: 12066,
        balance: 0,
        invoice: {
          reservationId: id,
          bill: 1,
          receiptNumber: '1/POSL1/1',
          issuedAt: NOW.toISOString(),
          total: 12066,
          currency: 'EUR',
          paymentMethod: 'cash',
        },
      });
      const invoice = paid.body.invoice as Json;
      expect(paid.body.invoices).toEqual([invoice]);
      expect(paid.body.bills).toMatchObject([{ bill: 1, paid: 12066, balance: 0, invoice }]);

      // The receipt is the till's to show, with whose document it is and what is no revenue.
      const receipt = await call('GET', tokenA, till(`receipts/${String(invoice.receiptId)}`));
      expect(receipt.status).toBe(200);
      expect(receipt.body).toMatchObject({
        total: 12066,
        totalPassThrough: 266,
        sourceModule: 'accommodation',
        sourceId: invoice.id,
        operatorName: 'Marta',
        fiscal: { mode: 'simulated' },
      });
      // And only accommodation may have it cancelled.
      const cancel = await call(
        'POST',
        tokenA,
        till(`receipts/${String(invoice.receiptId)}/cancel`),
        { reason: 'Wrong guest', clientRequestId: randomUUID() },
        session,
      );
      expect([cancel.status, cancel.body.error]).toEqual([409, 'ReceiptOwnedByModule']);

      const again = await pay(id, body);
      expect([again.status, again.body.repeated, (again.body.invoice as Json).id]).toEqual([
        200,
        true,
        invoice.id,
      ]);
      const second = await pay(id);
      expect(second.status).toBe(409);
      expect(second.body).toMatchObject({
        error: 'BillAlreadyInvoiced',
        bill: 1,
        receiptId: invoice.receiptId,
      });
      // The room's night is the hotel's revenue; the tourist tax is not.
      const overview = await call(
        'GET',
        tokenA,
        '/v1/overview?from=2026-12-10&to=2026-12-10&granularity=day',
      );
      const ofHotel = (overview.body.businessUnits as Json[]).find(
        (line) => (line.businessUnit as Json).id === hotel,
      );
      expect(ofHotel?.totals).toMatchObject([{ currency: 'EUR', revenue: 10442, expenses: 0 }]);
      // The night stayed, against the hotel's two rooms; a venue without rooms has none.
      expect(ofHotel?.roomNights).toEqual({ stayed: 1, available: 2 });
      const ofCafe = (overview.body.businessUnits as Json[]).find(
        (line) => (line.businessUnit as Json).id === cafe,
      );
      expect(ofCafe?.roomNights).toBeNull();
    });

    it('is refused by the till as the till refuses a sale, and the guest stays in the house', async () => {
      const id = await guestInHouse();
      const answer = async (res: Promise<Answer>) => {
        const { status, body } = await res;
        return [status, body.error];
      };

      // Nobody has said who takes the payment: never 401, which would sign the app out.
      expect(await answer(pay(id, payment(), null))).toEqual([403, 'staff_session_not_valid']);
      expect(await answer(pay(id, payment(), 'not-a-session'))).toEqual([
        403,
        'staff_session_not_valid',
      ]);
      // The reception's drawer has not been counted in.
      expect(await answer(pay(id))).toEqual([409, 'NoOpenShift']);
      expect(await answer(pay(id, payment({ tillRegisterId: MISSING_UUID })))).toEqual([
        404,
        'till_register_not_found',
      ]);

      await countIn();
      expect(await answer(pay(id, payment({ bill: 2 })))).toEqual([409, 'NothingToPay']);
      expect(await answer(pay(MISSING_UUID))).toEqual([404, 'reservation_not_found']);
      expect(await answer(pay(id, payment({ clientRequestId: 'again' })))).toEqual([
        400,
        'invalid_client_request_id',
      ]);
      expect(await answer(pay(id, payment({ tillRegisterId: 'nope' })))).toEqual([
        400,
        'invalid_till_register_id',
      ]);
      expect(await answer(pay(id, payment({ paymentMethod: 'transfer' })))).toEqual([
        400,
        'invalid_body',
      ]);
      // No amount travels with a payment: the server works the bill out.
      expect(await answer(pay(id, payment({ amount: 12066 })))).toEqual([400, 'invalid_body']);

      // Without the account the tourist tax is owed to, a bill with tourist tax cannot be invoiced.
      await put(settings());
      expect(await answer(pay(id))).toEqual([409, 'TouristTaxAccountNotSet']);
      // It must be an account something can be owed to.
      const wrong = await put(settings({ touristTaxAccountId: revenueAccount }));
      expect([wrong.status, wrong.body.error, wrong.body.reason]).toEqual([
        409,
        'TouristTaxAccountNotUsable',
        'not_a_liability',
      ]);
      expect((await put(settings({ touristTaxAccountId: 'nope' }))).body.error).toBe(
        'invalid_account_id',
      );

      const bill = await get(`reservations/${id}/bill`);
      expect(bill.body).toMatchObject({
        reservation: { status: 'in-house' },
        paid: 0,
        balance: 12066,
        invoices: [],
      });
      expect((await call('GET', tokenA, till('receipts'))).body.receipts).toEqual([]);
    });

    it('cancels an invoice through the till, opens the bill again, and lets it be corrected and paid anew', async () => {
      await countIn();
      const id = await guestInHouse();
      const paid = await pay(id);
      const invoice = paid.body.invoice as Json;
      const cancelUrl = (invoiceId: unknown) =>
        rooms(hotel, `reservations/${id}/bill/invoices/${String(invoiceId)}/cancel`);
      const cancel = (body: Json, staffSession: string | null = session, invoiceId = invoice.id) =>
        call('POST', tokenA, cancelUrl(invoiceId), body, staffSession ?? undefined);
      const answer = async (res: Promise<Answer>) => {
        const { status, body } = await res;
        return [status, body.error];
      };
      const request = { clientRequestId: randomUUID(), reason: '  Paid by card, rung up as cash ' };

      // Who cancels is said as at the till; a malformed request cancels nothing.
      expect(await answer(cancel(request, null))).toEqual([403, 'staff_session_not_valid']);
      expect(await answer(cancel(request, 'not-a-session'))).toEqual([
        403,
        'staff_session_not_valid',
      ]);
      expect(await answer(cancel({ ...request, reason: ' ' }))).toEqual([400, 'invalid_body']);
      expect(await answer(cancel({ clientRequestId: request.clientRequestId }))).toEqual([
        400,
        'invalid_body',
      ]);
      expect(await answer(cancel({ ...request, clientRequestId: 'again' }))).toEqual([
        400,
        'invalid_client_request_id',
      ]);
      expect(await answer(cancel(request, session, 'nope'))).toEqual([
        400,
        'invalid_stay_invoice_id',
      ]);
      expect(await answer(cancel(request, session, MISSING_UUID))).toEqual([
        404,
        'stay_invoice_not_found',
      ]);
      expect((await get(`reservations/${id}/bill`)).body).toMatchObject({
        paid: 12066,
        balance: 0,
      });

      const cancelled = await cancel(request);
      expect(cancelled.status).toBe(201);
      expect(cancelled.body).toMatchObject({
        repeated: false,
        reservation: { id, status: 'checked-out' },
        total: 12066,
        paid: 0,
        balance: 12066,
        invoices: [],
        invoice: {
          id: invoice.id,
          receiptNumber: '1/POSL1/1',
          cancellation: {
            at: NOW.toISOString(),
            by: USER_A,
            reason: 'Paid by card, rung up as cash',
            receiptNumber: '2/POSL1/1',
          },
        },
      });
      expect(cancelled.body.cancelledInvoices).toEqual([cancelled.body.invoice]);
      expect(cancelled.body.bills).toMatchObject([
        { bill: 1, paid: 0, balance: 12066, invoice: null },
      ]);

      // The cancellation is a receipt of the till that takes the invoice back.
      const cancellation = (cancelled.body.invoice as Json).cancellation as Json;
      const receipt = await call('GET', tokenA, till(`receipts/${String(cancellation.receiptId)}`));
      expect(receipt.body).toMatchObject({
        kind: 'cancellation',
        cancelsReceiptId: invoice.receiptId,
        total: -12066,
        totalPassThrough: -266,
        cancellationReason: 'Paid by card, rung up as cash',
      });

      const again = await cancel(request);
      expect([again.status, again.body.repeated]).toEqual([200, true]);
      const anew = await cancel({ ...request, clientRequestId: randomUUID() });
      expect(anew.status).toBe(409);
      expect(anew.body).toMatchObject({
        error: 'InvoiceAlreadyCancelled',
        cancellationReceiptNumber: '2/POSL1/1',
      });

      // The stay is in sight, with why and which invoice.
      expect((await get('unpaid-stays')).body.stays).toMatchObject([
        {
          reservation: { id },
          owed: 12066,
          reason: 'Paid by card, rung up as cash',
          cancelledInvoice: '1/POSL1/1',
        },
      ]);

      // After check-out a forgotten charge can go on the open bill; then it is paid again, by card.
      const late = await post(`reservations/${id}/bill/charges`, {
        clientRequestId: randomUUID(),
        department: 'minibar',
        description: 'Found after departure',
        amount: 650,
      });
      expect([late.status, late.body.balance]).toEqual([201, 12716]);
      const repaid = await pay(id, payment({ paymentMethod: 'card' }));
      expect(repaid.status).toBe(201);
      expect(repaid.body).toMatchObject({
        paid: 12716,
        balance: 0,
        invoice: {
          receiptNumber: '3/POSL1/1',
          total: 12716,
          paymentMethod: 'card',
          cancellation: null,
        },
      });
      expect((repaid.body.cancelledInvoices as Json[]).map((i) => i.receiptNumber)).toEqual([
        '1/POSL1/1',
      ]);
      expect((await get('unpaid-stays')).body).toEqual({ stays: [] });
      // Closed again: a charge now goes on the other bill or nowhere.
      const closed = await post(`reservations/${id}/bill/charges`, {
        clientRequestId: randomUUID(),
        department: 'minibar',
        description: 'Too late for this bill',
        amount: 100,
      });
      expect([closed.status, closed.body.error]).toEqual([409, 'BillAlreadyInvoiced']);

      // The day's revenue is the invoice that stands: the first and its cancellation are nothing.
      const overview = await call(
        'GET',
        tokenA,
        '/v1/overview?from=2026-12-10&to=2026-12-10&granularity=day',
      );
      const ofHotel = (overview.body.businessUnits as Json[]).find(
        (line) => (line.businessUnit as Json).id === hotel,
      );
      // 118.00 at 13 %: 104.42 net. 6.50 at 25 % and 3 %: 5.08 net.
      expect(ofHotel?.totals).toMatchObject([{ currency: 'EUR', revenue: 10442 + 508 }]);
    });

    it('lets a guest leave without paying for a reason, and keeps the stay in sight until it is paid', async () => {
      await countIn();
      const id = await guestInHouse();
      expect((await get('unpaid-stays')).body).toEqual({ stays: [] });

      const blank = await post(`reservations/${id}/check-out`, { unpaidReason: '  ' });
      expect([blank.status, blank.body.error]).toEqual([400, 'invalid_body']);
      const left = await post(`reservations/${id}/check-out`, {
        unpaidReason: '  The company pays by transfer ',
      });
      expect([left.status, left.body.status]).toEqual([200, 'checked-out']);

      const waiting = await get('unpaid-stays');
      expect(waiting.status).toBe(200);
      expect(waiting.body.stays).toMatchObject([
        {
          reservation: { id, status: 'checked-out' },
          owed: 12066,
          currency: 'EUR',
          bills: [1],
          leftAt: NOW.toISOString(),
          leftBy: USER_A,
          reason: 'The company pays by transfer',
        },
      ]);

      const paid = await pay(id, payment({ paymentMethod: 'card' }));
      expect([paid.status, paid.body.balance]).toEqual([201, 0]);
      expect((await get('unpaid-stays')).body).toEqual({ stays: [] });
    });

    it('takes what a minibar was used for from a room, on the bill, and says when the bill has changed', async () => {
      await countIn();
      const id = await guestInHouse();
      const beer = await created(rooms(hotel, 'minibar/items'), {
        name: ' Beer ',
        price: { amount: 450, currency: 'EUR' },
      });
      expect(beer).toMatchObject({ name: 'Beer', taxClassId: null, isActive: true });
      const again = await post('minibar/items', {
        name: 'beer',
        price: { amount: 1, currency: 'EUR' },
      });
      expect([again.status, again.body.error]).toEqual([409, 'MinibarItemNameAlreadyExists']);
      const own = await call(
        'PUT',
        tokenA,
        rooms(hotel, `minibar/items/${String(beer.id)}/tax-class`),
        { taxClassId: drinks },
      );
      expect([own.status, own.body.taxClassId]).toEqual([200, drinks]);

      // The guest stays until the 12th: nothing is charged to them today.
      const check = (overrides: Json = {}): Json => ({
        clientRequestId: randomUUID(),
        roomId: room101,
        used: [{ itemId: beer.id, quantity: 2 }],
        ...overrides,
      });
      const early = await post('minibar/checks', check());
      expect([early.status, early.body.error]).toEqual([409, 'NoStayForMinibar']);
      const shorter = await post(`reservations/${id}/dates`, { departure: '2026-12-11' });
      expect(shorter.status).toBe(200);
      // The night of arrival is owed whichever way the bill is asked for; a query it does not know is refused.
      expect((await get(`reservations/${id}/bill?leavingNow=true`)).body.total).toBe(12066);
      const odd = await get(`reservations/${id}/bill?leavingNow=yes`);
      expect([odd.status, odd.body.error]).toEqual([400, 'invalid_query']);
      expect((await get('minibar/rooms')).body).toEqual({
        rooms: [],
        items: [{ id: beer.id, name: 'Beer' }],
      });
      expect((await get(`reservations/${id}/minibar`)).body).toEqual({
        offered: true,
        lastCheck: null,
      });
      for (const [body, error] of [
        [check({ used: [{ itemId: beer.id, quantity: 0 }] }), 'invalid_body'],
        [check({ used: [{ itemId: beer.id, quantity: 1, amount: 1 }] }), 'invalid_body'],
        [check({ clientRequestId: 'x' }), 'invalid_client_request_id'],
        [check({ roomId: 'x' }), 'invalid_room_id'],
        [check({ used: [{ itemId: 'x', quantity: 1 }] }), 'invalid_minibar_item_id'],
      ] as const) {
        const refused = await post('minibar/checks', body);
        expect([refused.status, refused.body.error]).toEqual([400, error]);
      }

      // Paid and gone; what the room then shows goes on the second bill, and the answer says nothing of it.
      const stale = await pay(id, payment({ expectedTotal: 1 }));
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({
        error: 'BillChanged',
        total: { amount: 12066, currency: 'EUR' },
      });
      expect((await pay(id, payment({ expectedTotal: 12066 }))).status).toBe(201);
      const late = await post('minibar/checks', check());
      expect(late.status).toBe(201);
      expect(late.body).toEqual({
        roomId: room101,
        roomNumber: '101',
        pieces: 2,
        checkedAt: NOW.toISOString(),
        repeated: false,
      });
      expect((await get(`reservations/${id}/bill`)).body.bills).toMatchObject([
        { bill: 1, balance: 0 },
        { bill: 2, balance: 900 },
      ]);
      expect((await get(`reservations/${id}/minibar`)).body).toMatchObject({
        lastCheck: { at: NOW.toISOString(), by: USER_A, pieces: 2 },
      });
      const off = await call('GET', tokenA, rooms(cafe, 'minibar/rooms'));
      expect([off.status, off.body.error]).toEqual([403, 'module_not_enabled']);
      expect((await call('GET', tokenB, rooms(hotel, 'minibar/items'))).status).toBe(404);
    });

    it('makes the invoice out to a company when the payment names one, and limits its cash', async () => {
      await countIn();
      const id = await guestInHouse();
      // Invented, like the OIB's owner. Typed with what people type around it.
      const company = {
        name: '  Gradnja Osijek d.o.o. ',
        address: ' Vukovarska 12, 31000 Osijek',
        oib: 'HR 12345678903',
      };
      const asStored = {
        name: 'Gradnja Osijek d.o.o.',
        address: 'Vukovarska 12, 31000 Osijek',
        oib: '12345678903',
      };

      // A buyer is whole or not there, and its OIB is a real one.
      const { address: _address, ...noAddress } = company;
      for (const buyer of [noAddress, { ...company, name: ' ' }, { ...company, vatId: 'x' }]) {
        const refused = await pay(id, payment({ buyer }));
        expect([refused.status, refused.body.error]).toEqual([400, 'invalid_body']);
      }
      const wrongDigit = await pay(id, payment({ buyer: { ...company, oib: '12345678904' } }));
      expect(wrongDigit.status).toBe(400);
      // Why, and never what was typed: an OIB can be a person's.
      expect(wrongDigit.body).toEqual({ error: 'invalid_buyer_oib', reason: 'checksum' });
      const short = await pay(id, payment({ buyer: { ...company, oib: '1234567890' } }));
      expect(short.body).toEqual({ error: 'invalid_buyer_oib', reason: 'length' });
      const letters = await pay(id, payment({ buyer: { ...company, oib: '1234567890X' } }));
      expect(letters.body).toEqual({ error: 'invalid_buyer_oib', reason: 'not_digits' });

      // 120.66 and a bar bill of 600.00: more than one business may pay another in cash.
      const charged = await post(`reservations/${id}/bill/charges`, {
        clientRequestId: randomUUID(),
        department: 'bar',
        description: 'Reception for the site crew',
        amount: 60000,
      });
      expect(charged.status).toBe(201);
      const inCash = await pay(id, payment({ paymentMethod: 'cash', buyer: company }));
      expect(inCash.status).toBe(409);
      // Answered as the till answers its other refusals, with the two amounts in minor units.
      expect(inCash.body).toEqual({
        error: 'BusinessCashLimitExceeded',
        kind: 'BusinessCashLimitExceeded',
        limit: { amount: 70000, currency: 'EUR' },
        total: { amount: 72066, currency: 'EUR' },
      });
      expect((await get(`reservations/${id}/bill`)).body).toMatchObject({
        reservation: { status: 'in-house' },
        invoices: [],
      });

      // By card it is issued, with the company on the receipt as the receipt will print it.
      const paid = await pay(id, payment({ paymentMethod: 'card', buyer: company }));
      expect([paid.status, paid.body.balance]).toEqual([201, 0]);
      const invoice = paid.body.invoice as Json;
      const receipt = await call('GET', tokenA, till(`receipts/${String(invoice.receiptId)}`));
      expect(receipt.body).toMatchObject({ total: 72066, buyer: asStored });

      // The receipt that takes it back names the company too; a guest's own invoice names nobody.
      const cancelled = await call(
        'POST',
        tokenA,
        rooms(hotel, `reservations/${id}/bill/invoices/${String(invoice.id)}/cancel`),
        { clientRequestId: randomUUID(), reason: 'The guest pays it' },
        session,
      );
      expect(cancelled.status).toBe(201);
      const cancellation = (cancelled.body.invoice as Json).cancellation as Json;
      const taking = await call('GET', tokenA, till(`receipts/${String(cancellation.receiptId)}`));
      expect(taking.body).toMatchObject({ kind: 'cancellation', total: -72066, buyer: asStored });
      const own = await pay(id, payment({ paymentMethod: 'cash' }));
      expect(own.status).toBe(201);
      const ownReceipt = await call(
        'GET',
        tokenA,
        till(`receipts/${String((own.body.invoice as Json).receiptId)}`),
      );
      expect(ownReceipt.body).toMatchObject({ total: 72066, buyer: null });
    });
  });
});

describe('the guests of a stay', () => {
  const reservationId = async (overrides: Json = {}) =>
    String(
      (
        await created(
          rooms(hotel, 'reservations'),
          stay({ arrival: '2026-12-10', departure: '2026-12-12', ...overrides }),
        )
      ).id,
    );
  const ana = (overrides: Json = {}): Json => ({
    givenName: 'Ana',
    surname: 'Anić',
    sex: 'female',
    dateOfBirth: '1988-05-02',
    countryOfBirth: 'HRV',
    cityOfBirth: 'Osijek',
    citizenship: 'HRV',
    countryOfResidence: 'DEU',
    cityOfResidence: 'München',
    documentType: 'passport',
    documentNumber: 'P1234567',
    ...overrides,
  });

  it('offers what a form needs: every country by its two codes, and the closed lists', async () => {
    const options = await get('guest-options');

    expect(options.status).toBe(200);
    const countries = options.body.countries as Json[];
    expect(countries).toHaveLength(249);
    expect(countries.find((country) => country.code === 'HRV')).toEqual({
      code: 'HRV',
      alpha2: 'HR',
    });
    expect(options.body).toMatchObject({
      sexes: ['female', 'male'],
      documentTypes: ['identity-card', 'passport', 'other'],
    });
    expect(options.body.taxExemptions).toContain('disability');
  });

  it('enters, corrects and removes a guest, and says each time who is still missing', async () => {
    const id = await reservationId();
    expect((await get(`reservations/${id}/guests`)).body).toEqual({
      guests: [],
      expected: 2,
      missing: 2,
    });

    // Typed as a reception types: spaces around, a country in small letters.
    const added = await post(
      `reservations/${id}/guests`,
      ana({ surname: '  Anić ', citizenship: 'hrv', residenceAddress: ' Hauptstraße 5 ' }),
    );
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ expected: 2, missing: 1 });
    const guestId = String(added.body.guestId);
    expect((added.body.guests as Json[])[0]).toEqual({
      id: guestId,
      ...ana({ residenceAddress: 'Hauptstraße 5' }),
      documentErasedAt: null,
      taxExemption: null,
      // Not checked in yet: nothing is due.
      reports: {
        mode: null,
        arrival: { status: 'not-due', attempts: 0, error: null, reportedAt: null },
        departure: { status: 'not-due', attempts: 0, error: null, reportedAt: null },
      },
    });

    const corrected = await call(
      'PATCH',
      tokenA,
      rooms(hotel, `reservations/${id}/guests/${guestId}`),
      {
        surname: 'Anić-Horvat',
        taxExemption: 'work',
      },
    );
    expect(corrected.status).toBe(200);
    expect((corrected.body.guests as Json[])[0]).toMatchObject({
      surname: 'Anić-Horvat',
      taxExemption: 'work',
      givenName: 'Ana',
    });

    const removed = await post(`reservations/${id}/guests/${guestId}/remove`);
    expect([removed.status, removed.body]).toEqual([200, { guests: [], expected: 2, missing: 2 }]);
  });

  it('refuses what cannot be, naming the field and never repeating what was sent', async () => {
    const id = await reservationId();
    const cases: [Json, number, string, string?][] = [
      [ana({ sex: 'other' }), 400, 'invalid_body'],
      [ana({ dateOfBirth: '1988-02-30' }), 400, 'invalid_body'],
      [ana({ documentNumber: '   ' }), 400, 'invalid_body'],
      [ana({ nickname: 'Anči' }), 400, 'invalid_body'],
      [ana({ citizenship: 'XXX' }), 400, 'InvalidGuest', 'citizenship'],
      [ana({ dateOfBirth: '2031-01-01' }), 400, 'InvalidGuest', 'dateOfBirth'],
    ];
    for (const [body, status, error, field] of cases) {
      const res = await post(`reservations/${id}/guests`, body);
      expect([JSON.stringify(body), res.status, res.body.error, res.body.field]).toEqual([
        JSON.stringify(body),
        status,
        error,
        field,
      ]);
      // A refusal carries no particular of the person.
      expect(JSON.stringify(res.body)).not.toMatch(/P1234567|Osijek|1988-02-30|Anči/);
    }

    const first = await post(`reservations/${id}/guests`, ana());
    const twice = await post(`reservations/${id}/guests`, ana({ givenName: 'Anna' }));
    expect([twice.status, twice.body.error, twice.body.guestId]).toEqual([
      409,
      'GuestAlreadyOnStay',
      first.body.guestId,
    ]);
  });

  it('answers 404 for a stay or a guest that is not there, and 409 for a cancelled reservation', async () => {
    const id = await reservationId();
    const other = await reservationId({ arrival: '2026-12-15', departure: '2026-12-16' });
    const guestId = String((await post(`reservations/${id}/guests`, ana())).body.guestId);
    await post(`reservations/${other}/cancel`);

    const answers = [
      await get(`reservations/${UNKNOWN_ID}/guests`),
      await post(`reservations/${UNKNOWN_ID}/guests`, ana()),
      await call('PATCH', tokenA, rooms(hotel, `reservations/${id}/guests/${UNKNOWN_ID}`), {
        surname: 'X',
      }),
      await post(`reservations/${other}/guests/${guestId}/remove`),
      await post(`reservations/${other}/guests`, ana()),
      await call('PATCH', tokenA, rooms(hotel, `reservations/${id}/guests/nope`), {}),
    ];

    expect(answers.map((res) => [res.status, res.body.error])).toEqual([
      [404, 'reservation_not_found'],
      [404, 'reservation_not_found'],
      [404, 'stay_guest_not_found'],
      [409, 'GuestsNotAllowed'],
      [409, 'GuestsNotAllowed'],
      [400, 'invalid_stay_guest_id'],
    ]);
  });

  it('lists a stay as to register from check-in until its guests are all entered', async () => {
    const id = await reservationId();
    expect((await get('stays-to-register')).body).toEqual({ stays: [] });

    await post(`reservations/${id}/check-in`);
    const waiting = await get('stays-to-register');
    expect(waiting.body.stays).toMatchObject([
      {
        reservationId: id,
        guestName: 'Ana Anić',
        roomNumber: '101',
        status: 'in-house',
        expected: 2,
        entered: 0,
        missing: 2,
      },
    ]);

    await post(`reservations/${id}/guests`, ana());
    await post(
      `reservations/${id}/guests`,
      ana({ givenName: 'Ivan', sex: 'male', documentNumber: 'P7' }),
    );
    expect((await get('stays-to-register')).body).toEqual({ stays: [] });
  });

  it('reports the guests to the simulated register at check-in and check-out, and erases the number', async () => {
    const id = await reservationId();
    await post(`reservations/${id}/guests`, ana());
    await post(`reservations/${id}/check-in`);

    const inHouse = await get(`reservations/${id}/guests`);
    expect((inHouse.body.guests as Json[])[0]?.reports).toMatchObject({
      mode: 'simulated',
      arrival: { status: 'accepted', attempts: 1, error: null },
      departure: { status: 'not-due' },
    });

    await post(`reservations/${id}/check-out`);
    const gone = (await get(`reservations/${id}/guests`)).body.guests as Json[];
    expect(gone[0]).toMatchObject({
      documentNumber: null,
      reports: { arrival: { status: 'accepted' }, departure: { status: 'accepted' } },
    });
    expect(typeof gone[0]?.documentErasedAt).toBe('string');

    // Nothing is pending: sending again sends nothing.
    const again = await post(`reservations/${id}/guests/report`);
    expect([again.status, again.body.run]).toEqual([200, { accepted: 0, pending: 0 }]);
    // A guest who was reported cannot be taken off.
    const removed = await post(`reservations/${id}/guests/${String(gone[0]?.id)}/remove`);
    expect([removed.status, removed.body.error]).toEqual([409, 'GuestAlreadyReported']);
  });

  it('shows another tenant nothing of a stay and its guests', async () => {
    const id = await reservationId();
    await post(`reservations/${id}/guests`, ana());

    const theirs = await call('GET', tokenB, rooms(hotel, `reservations/${id}/guests`));

    expect(theirs.status).toBe(404);
  });
});

describe('lost and found', () => {
  const answer = async (res: Promise<Answer>) => {
    const { status, body } = await res;
    return [status, body.error];
  };
  const found = (overrides: Json = {}): Json => ({
    clientRequestId: randomUUID(),
    description: 'Phone charger',
    storage: 'Housekeeping office',
    ...overrides,
  });
  const items = async (query = '') => (await get(`found-items${query}`)).body.items as Json[];
  const patch = (id: unknown, body: Json) =>
    call('PATCH', tokenA, rooms(hotel, `found-items/${String(id)}`), body);
  const close = (id: unknown, body: Json) => post(`found-items/${String(id)}/close`, body);
  /** A guest who came today and has left room 101. This venue keeps no bills. */
  const stayThatLeft = async () => {
    const id = String(
      (
        await created(
          rooms(hotel, 'reservations'),
          stay({ arrival: '2026-12-10', departure: '2026-12-12', roomId: room101 }),
        )
      ).id,
    );
    for (const action of ['check-in', 'check-out']) {
      const done = await post(`reservations/${id}/${action}`);
      if (done.status !== 200) throw new Error(`fixture ${action} answered ${done.status}`);
    }
    return id;
  };

  it('registers what was found without saying whose stay, lists it with the stay, and ends it once', async () => {
    const reservationId = await stayThatLeft();
    expect(await items()).toEqual([]);

    const body = found({ description: '  Phone charger ', roomId: room101 });
    const registered = await post('found-items', body);
    expect(registered.status).toBe(201);
    // Whoever finds a thing may see no guest: the answer names no stay and nobody.
    expect(registered.body).toEqual({
      id: expect.any(String),
      description: 'Phone charger',
      roomId: room101,
      roomNumber: '101',
      storage: 'Housekeeping office',
      status: 'stored',
      foundAt: NOW.toISOString(),
      repeated: false,
    });
    const id = registered.body.id;
    const again = await post('found-items', body);
    expect([again.status, again.body.repeated, again.body.id]).toEqual([200, true, id]);
    const lobby = await post('found-items', found({ description: 'Umbrella' }));
    expect([lobby.status, lobby.body.roomId, lobby.body.roomNumber]).toEqual([201, null, null]);

    // The list is for a reader who may see guests: the stay that last left the room is on it.
    const listed = await items();
    expect(listed).toHaveLength(2);
    expect(listed.find((item) => item.id === id)).toMatchObject({
      description: 'Phone charger',
      roomNumber: '101',
      status: 'stored',
      foundBy: USER_A,
      lastStay: {
        reservationId,
        code: expect.stringMatching(/^R-\d{5}$/),
        checkedOutAt: NOW.toISOString(),
      },
      closing: null,
    });
    expect(listed.find((item) => item.id === lobby.body.id)).toMatchObject({ lastStay: null });
    expect((await items(`?reservationId=${reservationId}`)).map((item) => item.id)).toEqual([id]);

    // Where it is kept can be corrected; an empty body changes nothing.
    const moved = await patch(id, { storage: ' Reception safe ' });
    expect([moved.status, moved.body.storage]).toEqual([200, 'Reception safe']);
    expect((await patch(id, {})).body).toMatchObject({ storage: 'Reception safe' });

    // Something that goes to someone says to whom.
    const silent = await close(id, { outcome: 'returned' });
    expect([silent.status, silent.body.error, silent.body.outcome]).toEqual([
      400,
      'ClosingNoteRequired',
      'returned',
    ]);
    const returned = await close(id, { outcome: 'returned', note: ' Collected in person ' });
    expect(returned.status).toBe(200);
    expect(returned.body).toMatchObject({
      status: 'returned',
      closing: { at: NOW.toISOString(), by: USER_A, note: 'Collected in person' },
    });
    // Asked again the same way nothing changes; another way, and a correction, are refused.
    expect((await close(id, { outcome: 'returned', note: 'Posted' })).body).toMatchObject({
      closing: { note: 'Collected in person' },
    });
    const otherwise = await close(id, { outcome: 'disposed' });
    expect([otherwise.status, otherwise.body.error, otherwise.body.status]).toEqual([
      409,
      'FoundItemClosed',
      'returned',
    ]);
    expect(await answer(patch(id, { storage: 'Bin' }))).toEqual([409, 'FoundItemClosed']);
    // What is thrown away, or goes to the police, ends the same way.
    const disposed = await close(lobby.body.id, { outcome: 'disposed' });
    expect([disposed.status, disposed.body.status, (disposed.body.closing as Json).note]).toEqual([
      200,
      'disposed',
      null,
    ]);
  });

  it('refuses what is malformed or not there, and never repeats what was typed', async () => {
    const { id } = (await post('found-items', found())).body;
    expect(await answer(post('found-items', {}))).toEqual([400, 'invalid_body']);
    expect(await answer(post('found-items', found({ storage: ' ' })))).toEqual([
      400,
      'invalid_body',
    ]);
    // A stay is the server's to name.
    expect(await answer(post('found-items', found({ reservationId: MISSING_UUID })))).toEqual([
      400,
      'invalid_body',
    ]);
    const tooLong = await post(
      'found-items',
      found({ description: `Passport of ${'x'.repeat(200)}` }),
    );
    expect([tooLong.status, tooLong.body.error]).toEqual([400, 'invalid_body']);
    expect(JSON.stringify(tooLong.body)).not.toContain('Passport');
    expect(await answer(post('found-items', found({ clientRequestId: 'again' })))).toEqual([
      400,
      'invalid_client_request_id',
    ]);
    expect(await answer(post('found-items', found({ roomId: 'nope' })))).toEqual([
      400,
      'invalid_room_id',
    ]);
    expect(await answer(post('found-items', found({ roomId: MISSING_UUID })))).toEqual([
      404,
      'room_not_found',
    ]);

    expect(await answer(get('found-items?status=stored'))).toEqual([400, 'invalid_query']);
    expect(await answer(get('found-items?reservationId=nope'))).toEqual([
      400,
      'invalid_reservation_id',
    ]);
    expect(await answer(patch('nope', { storage: 'Bin' }))).toEqual([400, 'invalid_found_item_id']);
    expect(await answer(patch(MISSING_UUID, { storage: 'Bin' }))).toEqual([
      404,
      'found_item_not_found',
    ]);
    expect(await answer(patch(id, { roomId: room101 }))).toEqual([400, 'invalid_body']);
    expect(await answer(close(id, { outcome: 'lost' }))).toEqual([400, 'invalid_body']);
    expect(await answer(close(id, { outcome: 'returned', note: 'x'.repeat(301) }))).toEqual([
      400,
      'invalid_body',
    ]);
    expect(await answer(close(MISSING_UUID, { outcome: 'disposed' }))).toEqual([
      404,
      'found_item_not_found',
    ]);
    expect((await items()).map((item) => item.status)).toEqual(['stored']);
  });

  it('is behind the switch and the tenant like the rest', async () => {
    const { id } = (await post('found-items', found())).body;
    const off = await call('GET', tokenA, rooms(cafe, 'found-items'));
    expect([off.status, off.body.error]).toEqual([403, 'module_not_enabled']);
    expect((await call('GET', tokenB, rooms(hotel, 'found-items'))).status).toBe(404);
    const theirs = await call('POST', tokenB, rooms(hotel, `found-items/${String(id)}/close`), {
      outcome: 'disposed',
    });
    expect(theirs.status).toBe(404);
    expect((await items())[0]?.status).toBe('stored');
  });
});

describe('the group’s exceptions', () => {
  it('list a room out of order with its venue, follow the module’s switch, and show another tenant nothing', async () => {
    const out = await post(`rooms/${room101}/out-of-order`, { reason: 'Leaking pipe' });
    expect(out.status).toBe(200);

    const listed = await call('GET', tokenA, '/v1/exceptions');
    expect(listed.status).toBe(200);
    expect(listed.body.exceptions).toEqual([
      {
        id: `room-out-of-order:${room101}`,
        kind: 'room-out-of-order',
        severity: 'info',
        businessUnitId: hotel,
        at: NOW.toISOString(),
        roomId: room101,
        roomNumber: '101',
        reason: 'Leaking pipe',
      },
    ]);
    expect((await call('GET', tokenB, '/v1/exceptions')).body.exceptions).toEqual([]);

    const off = await call(
      'POST',
      tokenA,
      `/v1/business-units/${hotel}/modules/accommodation/disable`,
      {},
    );
    expect(off.status).toBe(200);
    expect((await call('GET', tokenA, '/v1/exceptions')).body.exceptions).toEqual([]);
  });
});

describe('finding any stay', () => {
  const find = (query: string) => get(`reservations?${query}`);
  const names = (a: Answer) => (a.body.reservations as Json[]).map((r) => String(r.guestName));

  it('searches every stay by name, number or room, the newest arrival first, a page at a time', async () => {
    const summer = await created(
      rooms(hotel, 'reservations'),
      stay({ guestName: 'Đuro Čačić', arrival: '2027-07-01', departure: '2027-07-05' }),
    );
    const ana = await created(rooms(hotel, 'reservations'), stay());
    const gone = await created(
      rooms(hotel, 'reservations'),
      stay({ guestName: 'Ana Marić', arrival: '2026-12-16', departure: '2026-12-18' }),
    );
    expect((await post(`reservations/${gone.id}/cancel`, {})).status).toBe(200);

    // Any part of the name, no marks needed, whatever the dates or the status.
    const byName = await find('search=ana');
    expect([byName.status, names(byName), byName.body.nextCursor]).toEqual([
      200,
      ['Ana Marić', 'Ana Anić'],
      null,
    ]);
    expect(names(await find(`search=${encodeURIComponent('  cacic ')}`))).toEqual(['Đuro Čačić']);
    expect(names(await find(`search=${encodeURIComponent('Čačić')}`))).toEqual(['Đuro Čačić']);
    // By the number as the screens write it, and by the room.
    expect(names(await find(`search=${String(ana.code)}`))).toEqual(['Ana Anić']);
    expect(names(await find(`search=${String(summer.roomNumber)}`))).toContain('Đuro Čačić');
    expect(names(await find('search=nobody'))).toEqual([]);

    // A page at a time: the cursor of one answer opens the next.
    const first = await find('search=ana&limit=1');
    expect(names(first)).toEqual(['Ana Marić']);
    const second = await find(`search=ana&limit=1&cursor=${String(first.body.nextCursor)}`);
    expect([names(second), second.body.nextCursor]).toEqual([['Ana Anić'], null]);
  });

  it('refuses a search of one character, and one that also names dates or a status', async () => {
    await created(rooms(hotel, 'reservations'), stay());
    const short = await find('search=a');
    expect([short.status, short.body.error]).toEqual([400, 'invalid_query']);
    expect((await find(`search=${'x'.repeat(101)}`)).body.error).toBe('invalid_query');
    for (const extra of ['from=2026-12-01', 'to=2026-12-31', 'status=booked']) {
      const mixed = await find(`search=ana&${extra}`);
      expect([extra, mixed.status, mixed.body.error, mixed.body.reason]).toEqual([
        extra,
        400,
        'invalid_query',
        'search_takes_no_filters',
      ]);
    }
    // Nothing of another tenant's is found: the venue itself is not.
    expect((await call('GET', tokenB, rooms(hotel, 'reservations?search=ana'))).status).toBe(404);
  });
});

describe('changing the room type, the plan and the price', () => {
  let family: string;
  let room201: string;
  let halfBoard: string;
  const terms = (id: string, body: Json) => post(`reservations/${id}/terms`, body);
  const answer = (a: Answer) => [a.status, a.body.error];

  beforeEach(async () => {
    family = String(
      (
        await created(rooms(hotel, 'room-types'), {
          name: 'Family',
          capacity: 4,
          rate: { amount: 19800, currency: 'EUR' },
        })
      ).id,
    );
    room201 = String(
      (await created(rooms(hotel, 'rooms'), { roomTypeId: family, number: '201', floor: 2 })).id,
    );
    halfBoard = String(
      (await created(rooms(hotel, 'rate-plans'), { name: 'Half board', adjustmentBp: 2200 })).id,
    );
  });

  it('upgrades a booking free of charge, then at the new price, and says what changed', async () => {
    const ana = await created(rooms(hotel, 'reservations'), stay({ roomId: room101 }));
    const id = String(ana.id);

    const free = await terms(id, { price: 'keep', roomTypeId: family });
    expect(free.status).toBe(200);
    expect(free.body).toMatchObject({
      roomTypeName: 'Family',
      roomNumber: '201',
      ratePlanName: 'Flexible rate',
      rate: { amount: 11800, currency: 'EUR' },
      movedFromRoom: '101',
      changes: [
        {
          kind: 'terms',
          at: NOW.toISOString(),
          by: USER_A,
          from: {
            roomType: 'Double',
            ratePlan: 'Flexible rate',
            room: '101',
            rate: { amount: 11800, currency: 'EUR' },
          },
          to: {
            roomType: 'Family',
            ratePlan: 'Flexible rate',
            room: '201',
            rate: { amount: 11800, currency: 'EUR' },
          },
        },
      ],
    });

    // Half board at today's price: 198.00 and 22 % more. The room stays.
    const dearer = await terms(id, { price: 'new', ratePlanId: halfBoard });
    expect([dearer.status, dearer.body.rate, dearer.body.movedFromRoom]).toEqual([
      200,
      { amount: 24156, currency: 'EUR' },
      null,
    ]);
    // Asked again, nothing changes and nothing more is recorded.
    const again = await terms(id, { price: 'new', ratePlanId: halfBoard });
    expect([again.status, (again.body.changes as Json[]).length]).toEqual([200, 2]);
    expect((await get(`reservations/${id}`)).body).toMatchObject({
      roomTypeId: family,
      roomId: room201,
      ratePlanId: halfBoard,
    });
  });

  it('refuses what cannot be: no room, too many people, a guest in the house, a body with an amount', async () => {
    const ana = await created(rooms(hotel, 'reservations'), stay({ roomId: room101 }));
    const id = String(ana.id);
    // The one family room is taken for those nights.
    await created(
      rooms(hotel, 'reservations'),
      stay({ guestName: 'Borna Babić', roomTypeId: family, adults: 4 }),
    );
    const none = await terms(id, { price: 'keep', roomTypeId: family });
    expect([none.status, none.body.error, none.body.roomTypeId]).toEqual([
      409,
      'NoRoomFree',
      family,
    ]);
    expect(answer(await terms(id, { price: 'keep', roomTypeId: family, roomId: room201 }))).toEqual(
      [409, 'RoomNotFree'],
    );
    expect(answer(await terms(id, { price: 'keep', roomId: room201 }))).toEqual([
      409,
      'RoomNotOfType',
    ]);

    // Malformed, or naming what is not there.
    for (const body of [
      {},
      { price: 'typed' },
      { price: 'keep', rate: { amount: 100, currency: 'EUR' } },
      { price: 'new', roomTypeId: 5 },
    ]) {
      expect([JSON.stringify(body), ...answer(await terms(id, body))]).toEqual([
        JSON.stringify(body),
        400,
        'invalid_body',
      ]);
    }
    expect(answer(await terms(id, { price: 'keep', roomTypeId: 'nope' }))).toEqual([
      400,
      'invalid_room_type_id',
    ]);
    expect(answer(await terms(id, { price: 'keep', roomTypeId: MISSING_UUID }))).toEqual([
      404,
      'room_type_not_found',
    ]);
    expect(answer(await terms(id, { price: 'keep', ratePlanId: MISSING_UUID }))).toEqual([
      404,
      'rate_plan_not_found',
    ]);
    expect(answer(await terms(MISSING_UUID, { price: 'keep' }))).toEqual([
      404,
      'reservation_not_found',
    ]);
    expect(
      (await call('POST', tokenB, rooms(hotel, `reservations/${id}/terms`), { price: 'keep' }))
        .status,
    ).toBe(404);

    // Once the guest is in the house the three are fixed.
    const here = await created(
      rooms(hotel, 'reservations'),
      stay({
        guestName: 'Cvita Car',
        roomId: room102,
        arrival: '2026-12-10',
        departure: '2026-12-13',
      }),
    );
    expect((await post(`reservations/${here.id}/check-in`, {})).status).toBe(200);
    expect(answer(await terms(String(here.id), { price: 'new', ratePlanId: halfBoard }))).toEqual([
      409,
      'TermsFixedAfterCheckIn',
    ]);
    expect((await get(`reservations/${id}`)).body).toMatchObject({
      roomTypeId: double,
      roomId: room101,
      changes: [],
    });
  });
});
