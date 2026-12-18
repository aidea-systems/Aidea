import {
  type BusinessUnitId,
  type LegalEntityId,
  isOk,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
} from '@bi/core';
import type { TaskLink } from '@bi/tasks';
import { describe, expect, it } from 'vitest';
import type { CallerAccess, RoleId } from '../../access.js';
import {
  TASK_SUBJECTS,
  TASK_SUBJECT_KINDS,
  linksShownTo,
  linksShownToWorker,
  subjectToListBy,
} from './task-subjects.js';

/**
 * The parts of what a task is about that need no database: who may ask
 * for the tasks of a thing, and which links a reader is shown. The
 * rest (`resolveAbout`) is covered over HTTP in
 * test/tasks.integration.test.ts.
 */

const UNIT = {
  id: unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000a1') satisfies BusinessUnitId,
  legalEntityId: unsafeLegalEntityId(
    '00000000-0000-0000-0000-0000000000b1',
  ) satisfies LegalEntityId,
  parentUnitId: null,
};
const ROOM_ID = '00000000-0000-0000-0000-000000000101';
const STAY_ID = '00000000-0000-0000-0000-000000000042';

const holding = (roleId: RoleId): CallerAccess => ({
  grants: [
    { id: null, roleId, place: { kind: 'unit', businessUnitId: UNIT.id, withOutlets: false } },
  ],
});

const room: TaskLink = { moduleKey: 'accommodation', kind: 'room', refId: ROOM_ID, label: '101' };
const stay: TaskLink = {
  moduleKey: 'accommodation',
  kind: 'reservation',
  refId: STAY_ID,
  label: 'R-00042',
};

describe('the kinds a task can be about', () => {
  it('each name a module, and only a stay needs the reception’s permission', () => {
    expect(TASK_SUBJECT_KINDS).toEqual(['room', 'reservation']);
    expect(TASK_SUBJECTS.room).toMatchObject({ permission: null, shownToWorker: true });
    expect(TASK_SUBJECTS.reservation).toMatchObject({
      permission: 'reception.read',
      forGuest: true,
      shownToWorker: false,
    });
  });
});

describe('subjectToListBy', () => {
  const ask = (roleId: RoleId, kind: 'room' | 'reservation', id: string) =>
    subjectToListBy({ unit: UNIT, access: holding(roleId) }, { kind, id });

  it('lets the reception ask for a stay’s tasks and a room’s', () => {
    expect(ask('front-office', 'reservation', STAY_ID)).toEqual({
      kind: 'ok',
      value: { moduleKey: 'accommodation', kind: 'reservation', refId: STAY_ID },
    });
    expect(isOk(ask('front-office', 'room', ROOM_ID))).toBe(true);
  });

  it('refuses a stay to someone who may not read reservations, and still gives them a room', () => {
    expect(ask('housekeeping', 'reservation', STAY_ID)).toEqual({
      kind: 'err',
      error: { kind: 'NotPermitted', permission: 'reception.read' },
    });
    expect(isOk(ask('housekeeping', 'room', ROOM_ID))).toBe(true);
  });

  it('refuses an id that is not one', () => {
    expect(ask('front-office', 'room', 'nope')).toMatchObject({
      error: { kind: 'InvalidAboutId', aboutKind: 'room' },
    });
  });
});

describe('which links a reader is shown', () => {
  it('shows a person doing the work the room and never the stay', () => {
    expect(linksShownToWorker([stay, room])).toEqual([room]);
  });

  it('shows a stay only to someone who may read reservations', () => {
    const shownTo = (roleId: RoleId) =>
      linksShownTo({ unit: UNIT, access: holding(roleId) }, [stay, room]);
    expect(shownTo('front-office')).toEqual([stay, room]);
    expect(shownTo('general-manager')).toEqual([stay, room]);
    expect(shownTo('housekeeping')).toEqual([room]);
  });

  it('leaves out a link of a kind, or of a module, it does not know', () => {
    const table: TaskLink = { ...room, moduleKey: 'table-service', kind: 'dining-table' };
    const otherRoom: TaskLink = { ...room, moduleKey: 'elsewhere' };
    expect(linksShownToWorker([table, otherRoom, room])).toEqual([room]);
    expect(linksShownTo({ unit: UNIT, access: holding('owner') }, [table, otherRoom])).toEqual([]);
  });
});
