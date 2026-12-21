import { describe, expect, it } from 'vitest'

import type { HandoverListView, HandoverView, TaskView } from '@/data/repositories'

import type { OpenException } from './exceptions'
import { formatTime } from '@/core/format'

import { doneEntries, exceptionEntries, gatherNotifications, handoverEntry, lateEntries, newWorkEntries, type NotificationVenue } from './notifications'

const ME = 'user-me'
const COLLEAGUE = 'user-colleague'
const NOW = new Date('2026-12-21T10:00:00Z')
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)

const HOTEL: NotificationVenue = { id: 'hotel', name: 'Hotel Dunav', placeWord: 'Room', tasksHref: '/unit/hotel/tasks' }
/** A venue of an application that has no word for the place a task is for. */
const NO_ROOMS: NotificationVenue = { id: 'hotel', name: 'Hotel Dunav', tasksHref: '/unit/hotel/tasks' }

const task = (over: Partial<TaskView> & { id: string }): TaskView => ({
  title: 'Extra towels',
  department: 'Housekeeping',
  mine: false,
  addedBy: COLLEAGUE,
  createdAt: minutesAgo(5),
  dueAt: new Date(NOW.getTime() + 30 * 60_000),
  status: 'open',
  priority: 'normal',
  source: 'guest-request',
  overdue: false,
  ...over,
})

const note = (over: Partial<HandoverView> & { id: string }): HandoverView => ({
  at: minutesAgo(90),
  by: 'A colleague',
  writtenBy: COLLEAGUE,
  department: 'Housekeeping',
  shift: 'Morning',
  text: 'The guest in 204 asked for a late check-out.',
  ...over,
})
const notes = (list: HandoverView[], writesFor: HandoverListView['writesFor'] = ['Housekeeping']): HandoverListView => ({ notes: list, writesFor })

describe('work that is new for the reader', () => {
  it('lists what nobody has started, with its room, and announces it', () => {
    const [line, ...rest] = newWorkEntries(HOTEL, [task({ id: 'a', room: { id: 'r', number: '204' } }), task({ id: 'b', status: 'in-progress' }), task({ id: 'c', status: 'done' })], ME)
    expect(rest).toEqual([])
    expect(line).toMatchObject({
      id: 'task:a',
      severity: 'info',
      sentence: 'Extra towels',
      location: 'Room 204 · Hotel Dunav',
      href: '/unit/hotel/tasks?record=a',
      news: ['task:a'],
      notice: 'New: Extra towels · Room 204',
    })
    expect(line?.urgent).toBeUndefined()
  })

  it('puts something urgent first and marks it to sound again', () => {
    const lines = newWorkEntries(HOTEL, [task({ id: 'newer', createdAt: minutesAgo(1) }), task({ id: 'urgent', title: 'Water on the floor', priority: 'urgent', createdAt: minutesAgo(20) })], ME)
    expect(lines.map((line) => line.id)).toEqual(['task:urgent', 'task:newer'])
    expect(lines[0]).toMatchObject({ severity: 'critical', sentence: 'Urgent: Water on the floor', notice: 'Urgent: Water on the floor', urgent: true })
  })

  it('says when a task was given to the reader, and names no room where the application has no word for one', () => {
    const [line] = newWorkEntries(NO_ROOMS, [task({ id: 'a', mine: true, priority: 'high', room: { id: 'r', number: '204' } })], ME)
    expect(line).toMatchObject({ severity: 'warning', location: 'given to you · Hotel Dunav', notice: 'New: Extra towels' })
  })

  it('lists a task the reader added themselves and does not announce it', () => {
    const [line] = newWorkEntries(HOTEL, [task({ id: 'own', addedBy: ME })], ME)
    expect(line).toMatchObject({ id: 'task:own', news: [] })
  })
})

describe('a task that nobody started in time', () => {
  const late = (over: Partial<TaskView> & { id: string }) => task({ dueAt: minutesAgo(12), createdAt: minutesAgo(30), ...over })

  it('tells whoever hands work out, with the room, the department and when it was due', () => {
    const lines = lateEntries(HOTEL, [late({ id: 'a', room: { id: 'r', number: '204' } })], [], NOW)
    const due = `due ${formatTime(minutesAgo(12))}`
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      id: 'late:a',
      severity: 'warning',
      sentence: 'Not started: Extra towels',
      location: `Room 204 · Housekeeping · ${due} · Hotel Dunav`,
      at: minutesAgo(12),
      href: '/unit/hotel/tasks?record=a',
      news: ['late:a'],
      notice: `Not started: Extra towels · Room 204 · ${due}`,
    })
  })

  it('says nothing of a task still in time, one someone started, or one that is closed', () => {
    const tasks = [task({ id: 'in-time' }), late({ id: 'started', status: 'in-progress' }), late({ id: 'done', status: 'done' }), late({ id: 'cancelled', status: 'cancelled' })]
    expect(lateEntries(HOTEL, tasks, [], NOW)).toEqual([])
  })

  it('leaves out a task on the reader’s own list, which has its line there, and puts the longest overdue first', () => {
    const own = late({ id: 'own', department: 'Front office' })
    const lines = lateEntries(HOTEL, [late({ id: 'recent', dueAt: minutesAgo(2) }), own, late({ id: 'oldest', dueAt: minutesAgo(50) })], [own], NOW)
    expect(lines.map((line) => line.id)).toEqual(['late:oldest', 'late:recent'])
  })
})

describe('a task the reader added is done', () => {
  const done = (over: Partial<TaskView> & { id: string }) => task({ status: 'done', addedBy: ME, completedBy: COLLEAGUE, completedAt: minutesAgo(3), assigneeName: 'Jasna (demo)', ...over })

  it('tells who did it and where, for half an hour', () => {
    const lines = doneEntries(HOTEL, [done({ id: 'a', room: { id: 'r', number: '204' } }), done({ id: 'old', completedAt: minutesAgo(31) })], ME, NOW)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      id: 'done:a',
      sentence: 'Done: Extra towels',
      location: 'Room 204 · Jasna (demo) · Hotel Dunav',
      at: minutesAgo(3),
      news: ['done:a'],
      notice: 'Done: Extra towels · Room 204 · Jasna (demo)',
    })
  })

  it('says nothing of a task someone else added, of one the reader finished themselves, or of one still to do', () => {
    expect(doneEntries(HOTEL, [done({ id: 'theirs', addedBy: COLLEAGUE }), done({ id: 'mine', completedBy: ME }), task({ id: 'open', addedBy: ME })], ME, NOW)).toEqual([])
  })
})

describe('handover notes not read', () => {
  it('is one line that counts them and announces each, without the text', () => {
    const line = handoverEntry(HOTEL, notes([note({ id: 'n2', at: minutesAgo(10) }), note({ id: 'n1' }), note({ id: 'read', acknowledgedBy: 'Jasna (demo)' })]), ME)
    expect(line).toMatchObject({
      id: 'handover:hotel',
      sentence: '2 handover notes not read yet',
      location: 'Housekeeping · Hotel Dunav',
      at: minutesAgo(10),
      href: '/unit/hotel/tasks?tab=handover',
      news: ['handover:n2', 'handover:n1'],
      notice: 'New handover note · Housekeeping',
    })
    expect(JSON.stringify(line)).not.toContain('late check-out')
  })

  it('leaves out the notes the reader wrote', () => {
    expect(handoverEntry(HOTEL, notes([note({ id: 'own', writtenBy: ME })]), ME)).toBeNull()
    expect(handoverEntry(HOTEL, notes([note({ id: 'own', writtenBy: ME }), note({ id: 'n1' })]), ME)?.sentence).toBe('1 handover note not read yet')
  })

  it('is absent for whoever reads every department', () => {
    expect(handoverEntry(HOTEL, notes([note({ id: 'n1' })], 'all'), ME)).toBeNull()
  })
})

describe('the exceptions on the bell', () => {
  const exception = (id: string, severity: OpenException['severity']): OpenException => ({
    id,
    severity,
    unitId: 'hotel',
    kind: 'stays-left-unpaid',
    at: minutesAgo(120),
    stays: 1,
    sentence: '1 stay ended with the bill still open',
    href: '/unit/hotel/front-desk?tab=unpaid',
    screen: 'Front desk',
  })

  it('are worded as the Exceptions screen words them; a note is listed and not announced', () => {
    const lines = exceptionEntries([exception('a', 'warning'), exception('b', 'info')], () => 'Hotel Dunav')
    expect(lines[0]).toMatchObject({ id: 'exception:a', sentence: '1 stay ended with the bill still open', location: 'Hotel Dunav · Front desk', news: ['exception:a'] })
    expect(lines[1]).toMatchObject({ id: 'exception:b', news: [] })
  })

  it('stand after the reader’s own work, what nobody started in time, what is done and the handover', () => {
    const lines = gatherNotifications({
      me: ME,
      now: NOW,
      venues: [
        {
          venue: HOTEL,
          mine: [task({ id: 'new' })],
          all: [task({ id: 'done', status: 'done', addedBy: ME, completedBy: COLLEAGUE, completedAt: minutesAgo(2) }), task({ id: 'late', dueAt: minutesAgo(5) }), task({ id: 'new', dueAt: minutesAgo(5) })],
          handovers: notes([note({ id: 'n1' })]),
        },
      ],
      exceptions: [exception('a', 'critical')],
      venueName: () => 'Hotel Dunav',
    })
    expect(lines.map((line) => line.id)).toEqual(['task:new', 'late:late', 'done:done', 'handover:hotel', 'exception:a'])
  })

  it('lists nothing for a venue whose lists are not read yet, and no late task before the reader’s own list is here', () => {
    expect(gatherNotifications({ me: ME, now: NOW, venues: [{ venue: HOTEL }], exceptions: [], venueName: () => '' })).toEqual([])
    const all = [task({ id: 'late', dueAt: minutesAgo(5) })]
    expect(gatherNotifications({ me: ME, now: NOW, venues: [{ venue: HOTEL, all }], exceptions: [], venueName: () => '' })).toEqual([])
  })
})
