import { randomUUID } from 'node:crypto';
import { type BusinessUnitId, type HandoverNoteId, unsafeHandoverNoteId } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { DEPARTMENTS } from '@bi/org-api';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type HandoverReach,
  type WriteHandoverNoteInput,
  acknowledgeHandoverNote,
  listHandoverNotes,
  writeHandoverNote,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  TASKS_USER_A,
  TASKS_USER_A2,
  cleanupTasksTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';
import {
  type As,
  type TestClock,
  UNKNOWN_ID,
  asA,
  asA2,
  asB,
  must,
  tasksDeps,
  testClock,
  venue,
} from './helpers/venue.js';

/**
 * Handover notes against a real database (docs/modules/tasks.md,
 * "HandoverNote"): writing one, who reads which, marking one as read
 * once, and what the database itself holds.
 */

const OIB_A = '18683136487';
const OIB_A2 = '34567890125';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let hotel: BusinessUnitId;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupTasksTestData(superuserDb);
  clock = testClock('2026-12-18T06:00:00Z');
  hotel = await venue(userDb, asA, OIB_A, 'Hotel Dunav');
});

afterAll(async () => {
  await cleanupTasksTestData(superuserDb);
});

const deps = () => tasksDeps(clock);
const later = (ms: number) => {
  clock.now = new Date(clock.now.getTime() + ms);
};

const write = (overrides: Partial<WriteHandoverNoteInput> = {}, as: As = asA) =>
  as(() =>
    writeHandoverNote(userDb, deps(), {
      businessUnitId: hotel,
      clientRequestId: randomUUID(),
      department: 'front-office',
      shift: 'Evening',
      text: 'The guest in 204 waits for a taxi at six.',
      ...overrides,
    }),
  );
const written = async (overrides: Partial<WriteHandoverNoteInput> = {}, as: As = asA) =>
  must('note', await write(overrides, as)).note;

const list = (reach: HandoverReach, as: As = asA, unit: BusinessUnitId = hotel) =>
  as(() => withTenantTx(userDb, (tx: TenantTx) => listHandoverNotes(tx, deps(), unit, { reach })));

const acknowledge = (noteId: HandoverNoteId, reach: HandoverReach = 'all', as: As = asA2) =>
  as(() => acknowledgeHandoverNote(userDb, deps(), { businessUnitId: hotel, noteId, reach }));

describe('writing a handover note', () => {
  it('records the department, the shift, the text, who wrote it and the server’s time', async () => {
    const note = await written({
      department: 'housekeeping',
      shift: 'Morning',
      text: 'Linen is late.',
    });
    expect(note).toMatchObject({
      businessUnitId: hotel,
      department: 'housekeeping',
      shift: 'Morning',
      text: 'Linen is late.',
      writtenBy: TASKS_USER_A,
      acknowledgedAt: null,
      acknowledgedBy: null,
    });
    expect(note.writtenAt.toISOString()).toBe('2026-12-18T06:00:00.000Z');
    expect((await list('all')).map((n) => n.id)).toEqual([note.id]);
  });

  it('refuses what is out of bounds, and an error never repeats the text', async () => {
    const secret = `Mr Horvat ${'x'.repeat(800)}`;
    const tooLong = await write({ text: secret });
    expect(tooLong).toMatchObject({ error: { kind: 'InvalidHandoverText' } });
    expect(JSON.stringify(tooLong)).not.toContain('Horvat');
    expect(await write({ text: '' })).toMatchObject({ error: { kind: 'InvalidHandoverText' } });
    expect(await write({ text: ' padded ' })).toMatchObject({
      error: { kind: 'InvalidHandoverText' },
    });
    expect(await write({ text: 'y'.repeat(800) })).toMatchObject({ kind: 'ok' });

    expect(await write({ shift: '' })).toMatchObject({ error: { kind: 'InvalidHandoverShift' } });
    expect(await write({ shift: 'z'.repeat(41) })).toMatchObject({
      error: { kind: 'InvalidHandoverShift' },
    });
    expect(await write({ clientRequestId: 'not-a-uuid' })).toMatchObject({
      error: { kind: 'InvalidClientRequestId' },
    });
    expect(await write({ businessUnitId: UNKNOWN_ID as BusinessUnitId })).toMatchObject({
      error: { kind: 'BusinessUnitNotFound' },
    });
    // One note was written in all of that.
    expect(await list('all')).toHaveLength(1);
  });

  it('is safe to repeat: the same request id makes one note, also for two copies that race', async () => {
    const clientRequestId = randomUUID();
    const first = must('first', await write({ clientRequestId }));
    const again = must('again', await write({ clientRequestId, text: 'Something else.' }));
    expect(first.repeated).toBe(false);
    expect(again.repeated).toBe(true);
    expect(again.note.id).toBe(first.note.id);
    expect(again.note.text).toBe(first.note.text);

    const racing = randomUUID();
    const both = await Promise.all([
      write({ clientRequestId: racing }),
      write({ clientRequestId: racing }),
    ]);
    const notes = both.map((result) => must('racing', result));
    expect(notes[0]?.note.id).toBe(notes[1]?.note.id);
    expect(notes.map((n) => n.repeated).sort()).toEqual([false, true]);
    expect(await list('all')).toHaveLength(2);
  });
});

describe('who reads a handover note', () => {
  it('is its department, or whoever reads the whole venue; the newest first', async () => {
    const desk = await written({ department: 'front-office' });
    later(HOUR);
    const rooms = await written({
      department: 'housekeeping',
      text: 'Trolley 2 has a loose wheel.',
    });
    later(HOUR);
    const repairs = await written({ department: 'maintenance', text: 'Boiler serviced.' });

    expect((await list('all')).map((n) => n.id)).toEqual([repairs.id, rooms.id, desk.id]);
    expect((await list(['housekeeping'])).map((n) => n.id)).toEqual([rooms.id]);
    expect((await list(['front-office'])).map((n) => n.id)).toEqual([desk.id]);
    expect((await list(['housekeeping', 'maintenance'])).map((n) => n.id)).toEqual([
      repairs.id,
      rooms.id,
    ]);
    // Someone who works in no department and does not read the whole venue reads none.
    expect(await list([])).toEqual([]);
  });

  it('keeps a note on the list until it is read, and then for seven days', async () => {
    const unread = await written({ text: 'Never read.' });
    const read = await written({ text: 'Read at once.' });
    must('acknowledged', await acknowledge(read.id));

    later(6 * DAY);
    expect((await list('all')).map((n) => n.id).sort()).toEqual([unread.id, read.id].sort());
    later(2 * DAY);
    expect((await list('all')).map((n) => n.id)).toEqual([unread.id]);
  });

  it('finds no note of another venue', async () => {
    const other = await venue(userDb, asA, OIB_A2, 'Hotel Sava');
    const note = await written();
    expect(await list('all', asA, other)).toEqual([]);
    expect(
      await asA2(() =>
        acknowledgeHandoverNote(userDb, deps(), {
          businessUnitId: other,
          noteId: note.id,
          reach: 'all',
        }),
      ),
    ).toMatchObject({ error: { kind: 'HandoverNoteNotFound' } });
  });
});

describe('marking a handover note as read', () => {
  it('records who and when, once: the first reader stays', async () => {
    const note = await written();
    later(2 * HOUR);
    const read = must('read', await acknowledge(note.id, ['front-office']));
    expect(read.acknowledgedBy).toBe(TASKS_USER_A2);
    expect(read.acknowledgedAt?.toISOString()).toBe('2026-12-18T08:00:00.000Z');

    later(HOUR);
    // Asked again, by the writer this time: the note as it is.
    const again = must('again', await acknowledge(note.id, 'all', asA));
    expect(again.acknowledgedBy).toBe(TASKS_USER_A2);
    expect(again.acknowledgedAt?.toISOString()).toBe('2026-12-18T08:00:00.000Z');
  });

  it('may be done by the person who wrote it', async () => {
    const note = await written();
    expect(must('own', await acknowledge(note.id, ['front-office'], asA)).acknowledgedBy).toBe(
      TASKS_USER_A,
    );
  });

  it('is never dated before the note, whatever a second clock says', async () => {
    const note = await written();
    later(-HOUR);
    const read = must('read', await acknowledge(note.id));
    expect(read.acknowledgedAt?.getTime()).toBe(note.writtenAt.getTime());
  });

  it('gives one reader to two people who press at the same moment', async () => {
    const note = await written();
    // The note's row is held until both readers are at it, so that
    // neither can have finished before the other looked. Without the
    // row lock in `acknowledgeHandoverNote` both would then see a note
    // nobody has read, and the database would refuse the second.
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => {};
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holding = superuserDb.transaction(async (tx) => {
      await tx.execute(sql`select 1 from app.handover_notes where id = ${note.id} for update`);
      held();
      await released;
    });
    await isHeld;
    const pressing = Promise.all([
      acknowledge(note.id, 'all', asA),
      acknowledge(note.id, 'all', asA2),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    release();
    await holding;

    const readers = (await pressing).map((outcome) => must('reader', outcome).acknowledgedBy);
    expect(readers[0]).not.toBeNull();
    expect(readers[0]).toBe(readers[1]);
    expect((await list('all'))[0]?.acknowledgedBy).toBe(readers[0]);
  });

  it('does not find a note outside the reader’s reach, or one that is not there', async () => {
    const note = await written({ department: 'front-office' });
    expect(await acknowledge(note.id, ['housekeeping'])).toMatchObject({
      error: { kind: 'HandoverNoteNotFound', id: note.id },
    });
    expect(await acknowledge(note.id, [])).toMatchObject({
      error: { kind: 'HandoverNoteNotFound' },
    });
    expect(await acknowledge(unsafeHandoverNoteId(UNKNOWN_ID))).toMatchObject({
      error: { kind: 'HandoverNoteNotFound' },
    });
    // Nothing of that marked it.
    expect((await list('all'))[0]?.acknowledgedAt).toBeNull();
  });
});

describe('what the database itself keeps of a handover note', () => {
  async function refusal(statement: ReturnType<typeof sql>) {
    try {
      await asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
      return null;
    } catch (e: unknown) {
      const r = e as { code?: string; constraint_name?: string };
      return { code: r.code, constraint: r.constraint_name };
    }
  }

  it('lets nobody rewrite a note or delete one', async () => {
    const note = await written();
    for (const change of [
      "body = 'Other'",
      "shift = 'Other'",
      "department = 'bar'",
      'written_at = now()',
    ]) {
      expect(
        await refusal(sql`update app.handover_notes set ${sql.raw(change)} where id = ${note.id}`),
      ).toMatchObject({ code: '42501' });
    }
    expect(await refusal(sql`delete from app.handover_notes where id = ${note.id}`)).toMatchObject({
      code: '42501',
    });
  });

  it('holds the reader and the moment together, and lets a note be read once', async () => {
    const note = await written();
    expect(
      await refusal(
        sql`update app.handover_notes set acknowledged_at = now() where id = ${note.id}`,
      ),
    ).toMatchObject({ code: '23514', constraint: 'handover_notes_acknowledged_consistency_check' });

    const mark = sql`update app.handover_notes set acknowledged_at = now(), acknowledged_by = ${TASKS_USER_A2}::uuid where id = ${note.id}`;
    expect(await refusal(mark)).toBeNull();
    // A second reader, around the service: refused for anyone.
    expect(await refusal(mark)).toMatchObject({
      code: '23000',
      constraint: 'handover_notes_acknowledged_once',
    });
    expect((await list('all'))[0]?.acknowledgedBy).toBe(TASKS_USER_A2);
  });

  it('accepts every department of the list and no other, and bounds the shift and the text', async () => {
    // The CHECK is paired with DEPARTMENTS in @bi/org-api (ADR 0012).
    for (const department of DEPARTMENTS) {
      expect((await written({ department })).department).toBe(department);
    }
    const note = await written();
    const insert = (department: string, shift: string, body: string) =>
      refusal(sql`insert into app.handover_notes (tenant_id, business_unit_id, department, shift, body, written_at, written_by, client_request_id)
        select tenant_id, business_unit_id, ${department}, ${shift}, ${body}, now(), ${TASKS_USER_A}::uuid, gen_random_uuid()
        from app.handover_notes where id = ${note.id}`);
    expect(await insert('garden', 'Morning', 'Text')).toMatchObject({
      code: '23514',
      constraint: 'handover_notes_department_check',
    });
    expect(await insert('bar', ' Morning', 'Text')).toMatchObject({
      code: '23514',
      constraint: 'handover_notes_shift_check',
    });
    expect(await insert('bar', 'Morning', 'x'.repeat(801))).toMatchObject({
      code: '23514',
      constraint: 'handover_notes_body_check',
    });
    expect(await insert('bar', 'Morning', 'Text')).toBeNull();
  });

  it('keeps the table to its tenant', async () => {
    const note = await written();
    const seenBy = (as: As) =>
      as(() =>
        withTenantTx(userDb, async (tx) => {
          const rows = await tx.execute(sql`select count(*)::int as n from app.handover_notes`);
          return (rows[0] as { n: number }).n;
        }),
      );
    expect(await seenBy(asA)).toBe(1);
    expect(await seenBy(asB)).toBe(0);

    // And through the services: tenant B finds neither the venue nor the note.
    expect(await list('all', asB)).toEqual([]);
    expect(await acknowledge(note.id, 'all', asB)).toMatchObject({
      error: { kind: 'BusinessUnitNotFound' },
    });
    expect(await write({}, asB)).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
  });
});
