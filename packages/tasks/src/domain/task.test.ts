import { describe, expect, it } from 'vitest';
import {
  TASK_STATUSES,
  type TaskStatus,
  type TaskStep,
  isDueInMinutes,
  isOverdue,
  isTextWithin,
  metadataWithStatusEvent,
  statusHistoryOf,
  stepOutcome,
} from './task.js';

describe('stepOutcome', () => {
  // The whole table of docs/modules/tasks.md, "Statuses".
  const table: Record<TaskStep, Record<TaskStatus, TaskStatus | 'same' | 'refused'>> = {
    start: { open: 'in-progress', 'in-progress': 'same', done: 'refused', cancelled: 'refused' },
    complete: { open: 'done', 'in-progress': 'done', done: 'same', cancelled: 'refused' },
    reopen: { open: 'same', 'in-progress': 'same', done: 'open', cancelled: 'refused' },
    cancel: { open: 'cancelled', 'in-progress': 'cancelled', done: 'refused', cancelled: 'same' },
  };
  for (const step of Object.keys(table) as TaskStep[]) {
    for (const status of TASK_STATUSES) {
      const expected = table[step][status];
      it(`${step} on a task that is ${status}: ${expected}`, () => {
        const outcome = stepOutcome(status, step);
        if (expected === 'same' || expected === 'refused') {
          expect(outcome).toEqual({ kind: expected });
        } else {
          expect(outcome).toEqual({ kind: 'move', to: expected });
        }
      });
    }
  }

  it('lets nothing out of cancelled', () => {
    for (const step of ['start', 'complete', 'reopen'] as const) {
      expect(stepOutcome('cancelled', step).kind).toBe('refused');
    }
  });
});

describe('isOverdue', () => {
  const dueAt = new Date('2026-12-18T10:00:00Z');
  it('is true only for a task still to do whose time has passed', () => {
    expect(isOverdue({ status: 'open', dueAt }, new Date('2026-12-18T10:00:01Z'))).toBe(true);
    expect(isOverdue({ status: 'in-progress', dueAt }, new Date('2026-12-18T11:00:00Z'))).toBe(
      true,
    );
    expect(isOverdue({ status: 'open', dueAt }, dueAt)).toBe(false);
    expect(isOverdue({ status: 'done', dueAt }, new Date('2026-12-19T00:00:00Z'))).toBe(false);
    expect(isOverdue({ status: 'cancelled', dueAt }, new Date('2026-12-19T00:00:00Z'))).toBe(false);
  });
});

describe('isTextWithin and isDueInMinutes', () => {
  it('wants text trimmed, not empty and within the bound', () => {
    expect(isTextWithin('Extra towels', 80)).toBe(true);
    expect(isTextWithin('', 80)).toBe(false);
    expect(isTextWithin(' towels', 80)).toBe(false);
    expect(isTextWithin('towels ', 80)).toBe(false);
    expect(isTextWithin('x'.repeat(80), 80)).toBe(true);
    expect(isTextWithin('x'.repeat(81), 80)).toBe(false);
  });

  it('wants whole minutes from one to a week', () => {
    expect(isDueInMinutes(1)).toBe(true);
    expect(isDueInMinutes(10080)).toBe(true);
    expect(isDueInMinutes(0)).toBe(false);
    expect(isDueInMinutes(10081)).toBe(false);
    expect(isDueInMinutes(1.5)).toBe(false);
    expect(isDueInMinutes(Number.NaN)).toBe(false);
  });
});

describe('status history', () => {
  it('adds an event at the end and reads it back, keeping other metadata', () => {
    const first = metadataWithStatusEvent(
      { note: 'kept' },
      { status: 'open', at: new Date('2026-12-18T09:00:00Z'), by: 'user-1' },
    );
    const second = metadataWithStatusEvent(first, {
      status: 'done',
      at: new Date('2026-12-18T09:12:00Z'),
      by: 'user-2',
    });
    expect(second.note).toBe('kept');
    expect(statusHistoryOf(second)).toEqual([
      { status: 'open', at: new Date('2026-12-18T09:00:00Z'), by: 'user-1' },
      { status: 'done', at: new Date('2026-12-18T09:12:00Z'), by: 'user-2' },
    ]);
  });

  it('reads no history as an empty one, and throws on a malformed entry', () => {
    expect(statusHistoryOf({})).toEqual([]);
    expect(() => statusHistoryOf({ status_history: 'nope' })).toThrow();
    expect(() =>
      statusHistoryOf({ status_history: [{ status: 'gone', at: 'x', by: 'y' }] }),
    ).toThrow();
    expect(() =>
      statusHistoryOf({ status_history: [{ status: 'open', at: 'not a time', by: 'y' }] }),
    ).toThrow();
  });
});
