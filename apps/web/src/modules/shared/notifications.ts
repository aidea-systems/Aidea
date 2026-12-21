import { formatTime } from '@/core/format'
import type { NotificationEntry } from '@/core/notifications/news'
import type { HandoverListView, TaskView } from '@/data/repositories'

import type { OpenException } from './exceptions'

/**
 * The lines of the bell, made from what the screens already read: a
 * reader's own tasks, the venue's tasks that nobody started in time, the
 * tasks they added, their department's handover notes, and the group's
 * exceptions. Nothing is stored for the bell: a line
 * is there while the record says so, and leaves when someone deals with it.
 *
 * No guest's name is in any line. A handover note's text is not shown: the
 * line says that there is one and opens it.
 */

/** A venue whose Tasks screen the reader has. */
export interface NotificationVenue {
  id: string
  name: string
  /** The application's word for the place a task is for: a hotel's "Room". */
  placeWord?: string
  /** The address of the venue's Tasks screen. */
  tasksHref: string
}

/** How long the person who added a task is told that it is done. */
export const DONE_SHOWN_MS = 30 * 60_000

const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ')
const placeOf = (task: TaskView, venue: NotificationVenue) => (venue.placeWord && task.room ? `${venue.placeWord} ${task.room.number}` : undefined)
const recordHref = (venue: NotificationVenue, task: TaskView) => `${venue.tasksHref}?record=${encodeURIComponent(task.id)}`

/**
 * Work that is new for the reader: on their own list (given to them, or
 * offered to their department) and not started by anyone. Starting it
 * takes the line away. Something urgent first, then the newest. A task the
 * reader added themselves is listed and not announced.
 */
export function newWorkEntries(venue: NotificationVenue, mine: readonly TaskView[], me: string): NotificationEntry[] {
  return mine
    .filter((task) => task.status === 'open')
    .toSorted((a, b) => Number(b.priority === 'urgent') - Number(a.priority === 'urgent') || b.createdAt.getTime() - a.createdAt.getTime())
    .map((task) => {
      const urgent = task.priority === 'urgent'
      const id = `task:${task.id}`
      return {
        id,
        severity: urgent ? 'critical' : task.priority === 'high' ? 'warning' : 'info',
        sentence: urgent ? `Urgent: ${task.title}` : task.title,
        location: joined(placeOf(task, venue), task.mine ? 'given to you' : undefined, venue.name),
        at: task.createdAt,
        href: recordHref(venue, task),
        news: task.addedBy === me ? [] : [id],
        notice: `${urgent ? 'Urgent' : 'New'}: ${joined(task.title, placeOf(task, venue))}`,
        ...(urgent ? { urgent: true } : {}),
      }
    })
}

/**
 * For whoever hands work out: a task whose time has passed and that nobody
 * has started. This is what the desk would otherwise phone about. Every
 * such task of the venue, not only the reader's own requests, so that the
 * next shift sees it too; the one due longest ago first. It leaves when
 * someone starts the task.
 *
 * `tasks` is every task of the venue. A task on the reader's own list
 * (`own`) is left out: it already has its line there, as work to start.
 * One that was started and runs late is left out too: someone is on it.
 */
export function lateEntries(venue: NotificationVenue, tasks: readonly TaskView[], own: readonly TaskView[], now: Date): NotificationEntry[] {
  const mine = new Set(own.map((task) => task.id))
  return tasks
    .filter((task) => task.status === 'open' && task.dueAt.getTime() < now.getTime() && !mine.has(task.id))
    .toSorted((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
    .map((task) => {
      const id = `late:${task.id}`
      const due = `due ${formatTime(task.dueAt)}`
      return {
        id,
        severity: 'warning',
        sentence: `Not started: ${task.title}`,
        location: joined(placeOf(task, venue), task.department, due, venue.name),
        at: task.dueAt,
        href: recordHref(venue, task),
        news: [id],
        notice: `Not started: ${joined(task.title, placeOf(task, venue), due)}`,
      }
    })
}

/**
 * For whoever added a task: that someone else has done it, for half an
 * hour after. `tasks` is every task of the venue, as a reader who hands
 * work out reads them.
 */
export function doneEntries(venue: NotificationVenue, tasks: readonly TaskView[], me: string, now: Date): NotificationEntry[] {
  return tasks
    .flatMap((task) => (task.status === 'done' && task.completedAt && task.addedBy === me && task.completedBy !== me ? [{ task, at: task.completedAt }] : []))
    .filter(({ at }) => now.getTime() - at.getTime() < DONE_SHOWN_MS)
    .toSorted((a, b) => b.at.getTime() - a.at.getTime())
    .map(({ task, at }) => {
      const id = `done:${task.id}`
      return {
        id,
        severity: 'info',
        sentence: `Done: ${task.title}`,
        location: joined(placeOf(task, venue), task.assigneeName, venue.name),
        at,
        href: recordHref(venue, task),
        news: [id],
        notice: `Done: ${joined(task.title, placeOf(task, venue), task.assigneeName)}`,
      }
    })
}

/**
 * One line for the handover notes of the reader's departments that nobody
 * has read, their own left out. Nothing for whoever reads every
 * department's notes: those are not theirs to read.
 */
export function handoverEntry(venue: NotificationVenue, list: HandoverListView, me: string): NotificationEntry | null {
  if (list.writesFor === 'all') return null
  const unread = list.notes.filter((note) => !note.acknowledgedBy && note.writtenBy !== me)
  const newest = unread[0]
  if (!newest) return null
  const departments = [...new Set(unread.map((note) => note.department))].join(', ')
  return {
    id: `handover:${venue.id}`,
    severity: 'info',
    sentence: unread.length === 1 ? '1 handover note not read yet' : `${unread.length} handover notes not read yet`,
    location: joined(departments, venue.name),
    at: newest.at,
    href: `${venue.tasksHref}?tab=handover`,
    news: unread.map((note) => `handover:${note.id}`),
    notice: `New handover note · ${newest.department}`,
  }
}

/**
 * The group's exceptions, worded as the Exceptions screen words them. A
 * note among them (a room out of order, a drawer that differed) is listed
 * and not announced.
 */
export function exceptionEntries(exceptions: readonly OpenException[], venueName: (unitId: string) => string): NotificationEntry[] {
  return exceptions.map((entry) => {
    const id = `exception:${entry.id}`
    return {
      id,
      severity: entry.severity,
      sentence: entry.sentence,
      location: `${venueName(entry.unitId)} · ${entry.screen}`,
      at: entry.at,
      href: entry.href,
      news: entry.severity === 'info' ? [] : [id],
      notice: entry.sentence,
    }
  })
}

/** What was read for one venue. A list is absent while it is being read, or when the reader does not read it. */
export interface VenueNotifications {
  venue: NotificationVenue
  /** The reader's own tasks. */
  mine?: readonly TaskView[]
  /** Every task of the venue, for a reader who hands work out. */
  all?: readonly TaskView[]
  handovers?: HandoverListView
}

/** The bell's lines in the order it lists them: the reader's own work, what nobody started in time, what they asked for and is done, handover notes, then the exceptions. */
export function gatherNotifications(input: {
  me: string
  now: Date
  venues: readonly VenueNotifications[]
  exceptions: readonly OpenException[]
  venueName: (unitId: string) => string
}): NotificationEntry[] {
  const { me, now, venues } = input
  return [
    ...venues.flatMap(({ venue, mine }) => (mine ? newWorkEntries(venue, mine, me) : [])),
    // Only once the reader's own list is here too: a task of theirs must not be listed twice for a moment.
    ...venues.flatMap(({ venue, all, mine }) => (all && mine ? lateEntries(venue, all, mine, now) : [])),
    ...venues.flatMap(({ venue, all }) => (all ? doneEntries(venue, all, me, now) : [])),
    ...venues.flatMap(({ venue, handovers }) => (handovers ? (handoverEntry(venue, handovers, me) ?? []) : [])),
    ...exceptionEntries(input.exceptions, input.venueName),
  ]
}
