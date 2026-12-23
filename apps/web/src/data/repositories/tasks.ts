import { apiGet, apiPatch, apiPost } from '../api/http'
import type { HandoverNoteResponse, HandoverNotesResponse, MyTasksResponse, TaskResponse, TaskTemplateResponse, TaskTemplatesResponse, TasksResponse } from '../api/types'

import { getMyStaffMember } from './desk'
import { withSentences } from './errors'
import { listRooms } from './hotel'

/**
 * The Tasks screen (spec 8.3) and a hotel's requests, on the tasks of the
 * server (apps/api, routes/tasks; ADR 0028).
 *
 * The view keeps the shape the screen was built for and adds what the
 * server has and the original did not: what a task is about (a room, a
 * stay), a fourth status (`cancelled`, with its reason), and who has it by
 * id, for giving it to someone else.
 *
 * Two readers, two reads. Someone who hands work out reads every task of
 * the venue. Someone who does it reads their own: what is given to the
 * staff member they are linked to, and what their department has that
 * nobody took. The screen says which reader it is.
 */

/** A department as the server names it, and as the screens do. The server's list is closed (packages/org-api). */
const DEPARTMENTS: Readonly<Record<string, string>> = {
  management: 'Management',
  'front-office': 'Front office',
  housekeeping: 'Housekeeping',
  maintenance: 'Maintenance',
  sales: 'Sales',
  finance: 'Finance',
  security: 'Security',
  service: 'Service',
  kitchen: 'Kitchen',
  bar: 'Bar',
}
const departmentLabel = (key: string): string => DEPARTMENTS[key] ?? key
const departmentKey = (label: string): string | undefined => Object.entries(DEPARTMENTS).find(([, name]) => name === label)?.[0]

/** Of the departments an application lists, those the server knows: the ones a task can go to. */
export const taskDepartmentsOf = (labels: readonly string[]): string[] => labels.filter((label) => departmentKey(label) !== undefined)

export interface TaskView {
  id: string
  title: string
  detail?: string
  department: string
  assigneeName?: string
  /** The staff member who has it. */
  assigneeId?: string
  /** Assigned to the reader. */
  mine: boolean
  /** The user who added it. */
  addedBy: string
  createdAt: Date
  dueAt: Date
  status: 'open' | 'in-progress' | 'done' | 'cancelled'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  /** `guest-request` is a task someone added because a guest asked; `maintenance` is a fault someone reported. */
  source: string
  completedAt?: Date
  /** The user who marked it as done. */
  completedBy?: string
  cancelledAt?: Date
  cancellationReason?: string
  overdue: boolean
  /** The room it is for, where it is for one. */
  room?: { id: string; number: string }
  /** The stay it was asked for. Absent for a reader who may not open reservations. */
  stay?: { id: string; code: string }
}

const linkOf = (task: TaskResponse, kind: string) => task.links.find((link) => link.module === 'accommodation' && link.kind === kind)

export function taskViewOf(task: TaskResponse, asOf: Date, myStaffMemberId: string | null): TaskView {
  const room = linkOf(task, 'room')
  const stay = linkOf(task, 'reservation')
  const dueAt = new Date(task.dueAt)
  const toDo = task.status === 'open' || task.status === 'in-progress'
  return {
    id: task.id,
    title: task.title,
    ...(task.detail === null ? {} : { detail: task.detail }),
    department: departmentLabel(task.department),
    ...(task.assigneeName === null ? {} : { assigneeName: task.assigneeName }),
    ...(task.assigneeStaffMemberId === null ? {} : { assigneeId: task.assigneeStaffMemberId }),
    mine: myStaffMemberId !== null && task.assigneeStaffMemberId === myStaffMemberId,
    addedBy: task.createdBy,
    createdAt: new Date(task.createdAt),
    dueAt,
    status: task.status,
    priority: task.priority,
    source: task.source,
    ...(task.completedAt === null ? {} : { completedAt: new Date(task.completedAt) }),
    ...(task.completedBy === null ? {} : { completedBy: task.completedBy }),
    ...(task.cancelledAt === null ? {} : { cancelledAt: new Date(task.cancelledAt) }),
    ...(task.cancellationReason === null ? {} : { cancellationReason: task.cancellationReason }),
    overdue: toDo && dueAt.getTime() < asOf.getTime(),
    ...(room === undefined ? {} : { room: { id: room.id, number: room.label ?? '' } }),
    ...(stay === undefined ? {} : { stay: { id: stay.id, code: stay.label ?? '' } }),
  }
}

const base = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}/tasks`
const taskPath = (unitId: string, taskId: string) => `${base(unitId)}/tasks/${encodeURIComponent(taskId)}`

/** What to say when a change to a task is refused. The codes are those of apps/api, routes/tasks. */
const REFUSALS = {
  task_not_found: 'This task is no longer on your list. A colleague may have taken it.',
  TaskStepNotAllowed: (payload: Record<string, unknown>) =>
    payload.status === 'cancelled' ? 'This task was cancelled.' : payload.status === 'done' ? 'This task is already done. Open it again first.' : 'That cannot be done with this task as it stands.',
  StaffMemberNotAtVenue: 'That person does not work here any more.',
  not_linked_to_staff: 'Your sign-in is not linked to a staff member, so a task cannot be yours. Ask an owner to link it under Users and roles.',
  task_template_not_found: 'That kind of request is no longer offered. Close the form and open it again.',
  TaskTemplateInactive: 'That kind of request is no longer offered. Close the form and open it again.',
  about_not_found: 'The room or the stay is no longer there.',
  ReservationNotCurrent: 'This stay is over or was cancelled, so nothing can be asked for it.',
  ReservationNotInRoom: 'The guest has moved to another room. Close the form and open it again.',
  module_not_enabled: 'Tasks are switched off for this property.',
  BusinessUnitInactive: 'This property is closed.',
} as const

/** A task's place in the order a list shows: the reader's own to do first; the server already put what is to do before the rest. */
export interface TaskListView {
  tasks: TaskView[]
  /** For a reader of their own tasks: whether their sign-in is linked to a staff member who works here. */
  linked: boolean
}

/**
 * The tasks a reader sees. With `all`, every task of the venue that is
 * still to do, and those closed in the last seven days. Without it, the
 * reader's own.
 */
export async function listTasks(unitId: string, options: { all: boolean }): Promise<TaskListView> {
  const asOf = new Date()
  if (options.all) {
    const [answer, me] = await Promise.all([apiGet<TasksResponse>(`${base(unitId)}/tasks`), getMyStaffMember()])
    return { tasks: answer.tasks.map((task) => taskViewOf(task, asOf, me?.staffMemberId ?? null)), linked: true }
  }
  const answer = await apiGet<MyTasksResponse>(`${base(unitId)}/mine`)
  return { tasks: answer.tasks.map((task) => taskViewOf(task, asOf, answer.staffMember?.id ?? null)), linked: answer.staffMember !== null }
}

/** Every task about one room, or asked for one stay: newest request first among those to do. */
export async function listRequestsAbout(unitId: string, about: { kind: 'room' | 'reservation'; id: string }): Promise<TaskView[]> {
  const [answer, me] = await Promise.all([
    apiGet<TasksResponse>(`${base(unitId)}/tasks?aboutKind=${about.kind}&aboutId=${encodeURIComponent(about.id)}`),
    getMyStaffMember(),
  ])
  const asOf = new Date()
  return answer.tasks.map((task) => taskViewOf(task, asOf, me?.staffMemberId ?? null))
}

/** A kind of request the venue offers: what reception picks from. */
export interface RequestTypeView {
  id: string
  title: string
  department: string
  priority: TaskView['priority']
  dueInMinutes: number
  /** False for one the venue switched off: offered to nobody, kept in the list of whoever manages it. */
  active: boolean
}

/** A kind of request as the screens read it: the department by its name on screen. */
export const requestTypeViewOf = (template: TaskTemplateResponse): RequestTypeView => ({
  id: template.id,
  title: template.title,
  department: departmentLabel(template.department),
  priority: template.priority,
  dueInMinutes: template.dueInMinutes,
  active: template.isActive,
})

/**
 * The venue's kinds of request in the order it offers them. With `all`,
 * also the ones it switched off, for whoever keeps the list.
 */
export async function listRequestTypes(unitId: string, options: { all?: boolean } = {}): Promise<RequestTypeView[]> {
  const answer = await apiGet<TaskTemplatesResponse>(`${base(unitId)}/templates${options.all ? '?includeInactive=true' : ''}`)
  return answer.templates.map(requestTypeViewOf)
}

/** "15 min", "2 h", "1 h 30 min", "1 day": how long a kind of request may take, as the screens say it. */
export function dueWithinLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? '1 day' : `${minutes / 1440} days`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return [hours > 0 ? `${hours} h` : undefined, rest > 0 ? `${rest} min` : undefined].filter(Boolean).join(' ')
}

/** What to say when a change to the venue's list is refused. The codes are those of apps/api, routes/tasks/templates. */
const REQUEST_TYPE_REFUSALS = {
  TaskTemplateTitleAlreadyExists: 'There is already a request type of that name. If it is switched off, switch it back on instead.',
  CannotUpdateInactiveTaskTemplate: 'This request type is switched off. Switch it on to change it.',
  task_template_not_found: 'This request type is no longer there. Close the form and look at the list again.',
  module_not_enabled: 'Tasks are switched off for this property.',
  BusinessUnitInactive: 'This property is closed.',
} as const

/** What a kind of request is made of. `department` is a label the screen offered (`taskDepartmentsOf`). */
export interface RequestTypeFields {
  title: string
  department: string
  priority: TaskView['priority']
  dueInMinutes: number
}

const templateBodyOf = (fields: Partial<RequestTypeFields>) => ({
  ...(fields.title === undefined ? {} : { title: fields.title }),
  ...(fields.department === undefined ? {} : { department: departmentKey(fields.department) ?? fields.department }),
  ...(fields.priority === undefined ? {} : { priority: fields.priority }),
  ...(fields.dueInMinutes === undefined ? {} : { dueInMinutes: fields.dueInMinutes }),
})

/** Adds a kind of request to the venue's list. It is offered last, and at once. */
export async function addRequestType(unitId: string, fields: RequestTypeFields): Promise<RequestTypeView> {
  return requestTypeViewOf(await withSentences(() => apiPost<TaskTemplateResponse>(`${base(unitId)}/templates`, templateBodyOf(fields)), REQUEST_TYPE_REFUSALS))
}

/** Changes a kind of request. Requests already made keep their words: a task copied them when it was added. */
export async function changeRequestType(unitId: string, id: string, changes: Partial<RequestTypeFields>): Promise<RequestTypeView> {
  return requestTypeViewOf(await withSentences(() => apiPatch<TaskTemplateResponse>(`${base(unitId)}/templates/${encodeURIComponent(id)}`, templateBodyOf(changes)), REQUEST_TYPE_REFUSALS))
}

/** Switches a kind of request off (offered to nobody; the requests made from it stay) or back on. */
export async function setRequestTypeActive(unitId: string, id: string, active: boolean): Promise<RequestTypeView> {
  return requestTypeViewOf(
    await withSentences(() => apiPost<TaskTemplateResponse>(`${base(unitId)}/templates/${encodeURIComponent(id)}/${active ? 'reactivate' : 'deactivate'}`, {}), REQUEST_TYPE_REFUSALS),
  )
}

const viewOfAnswer = async (task: TaskResponse): Promise<TaskView> => taskViewOf(task, new Date(), (await getMyStaffMember())?.staffMemberId ?? null)

/**
 * Adds a request of one of the venue's kinds, for a room and, when a guest
 * asked, their stay. `clientRequestId` is made once per opened form, so a
 * form sent twice makes one task.
 */
export async function addRequest(input: { unitId: string; clientRequestId: string; requestTypeId: string; detail?: string; roomId?: string; reservationId?: string }): Promise<TaskView> {
  const about = [...(input.roomId === undefined ? [] : [{ kind: 'room', id: input.roomId }]), ...(input.reservationId === undefined ? [] : [{ kind: 'reservation', id: input.reservationId }])]
  const task = await withSentences(
    () =>
      apiPost<TaskResponse>(`${base(input.unitId)}/tasks`, {
        clientRequestId: input.clientRequestId,
        templateId: input.requestTypeId,
        ...(input.detail === undefined || input.detail === '' ? {} : { detail: input.detail }),
        ...(about.length === 0 ? {} : { about }),
      }),
    REFUSALS,
  )
  return viewOfAnswer(task)
}

/** Adds a task said in full. `department` is a label the screen offered (`taskDepartmentsOf`). */
export async function addTask(input: { unitId: string; clientRequestId: string; title: string; department: string; priority: TaskView['priority']; dueInHours: number }): Promise<TaskView> {
  const task = await withSentences(
    () =>
      apiPost<TaskResponse>(`${base(input.unitId)}/tasks`, {
        clientRequestId: input.clientRequestId,
        title: input.title,
        department: departmentKey(input.department),
        priority: input.priority,
        dueInMinutes: Math.round(input.dueInHours * 60),
      }),
    REFUSALS,
  )
  return viewOfAnswer(task)
}

/**
 * Moves a task on: started, done, or open again. `own` says the reader does
 * the work and does not hand it out: their steps go through their own list,
 * where starting or finishing an untaken task makes it theirs.
 */
export async function setTaskStatus(unitId: string, taskId: string, status: 'open' | 'in-progress' | 'done', options: { own: boolean }): Promise<TaskView> {
  const step = status === 'in-progress' ? 'start' : status === 'done' ? 'complete' : 'reopen'
  const path = options.own ? `${base(unitId)}/mine/${encodeURIComponent(taskId)}/${step}` : `${taskPath(unitId, taskId)}/${step}`
  return viewOfAnswer(await withSentences(() => apiPost<TaskResponse>(path, {}), REFUSALS))
}

/** Gives a task to someone who works here, or with `null` to nobody. */
export async function assignTask(unitId: string, taskId: string, staffMemberId: string | null): Promise<TaskView> {
  return viewOfAnswer(await withSentences(() => apiPost<TaskResponse>(`${taskPath(unitId, taskId)}/assign`, { staffMemberId }), REFUSALS))
}

/** Cancels a task that should not be done, with a reason. A cancelled task does not come back. */
export async function cancelTask(unitId: string, taskId: string, reason: string): Promise<TaskView> {
  return viewOfAnswer(await withSentences(() => apiPost<TaskResponse>(`${taskPath(unitId, taskId)}/cancel`, { reason }), REFUSALS))
}

/**
 * Faults: what is broken and waits for maintenance (apps/api, ADR 0028,
 * "Faults"). A fault is a task for the maintenance department, so the view
 * is a task's; the Maintenance screen calls it a work order.
 */

/** How long maintenance has for a fault, by its priority. The server's rule (packages/tasks), repeated for a form's hint. */
export const FAULT_DUE_HINT = 'Urgent is due in 4 hours, high in a day, normal in 3 days, low in a week.'

/** A venue's faults: those still to do, the soonest due first, then those closed in the last seven days. */
export async function listFaults(unitId: string): Promise<TaskView[]> {
  const [answer, me] = await Promise.all([apiGet<TasksResponse>(`${base(unitId)}/tasks?source=maintenance`), getMyStaffMember()])
  const asOf = new Date()
  return answer.tasks.map((task) => taskViewOf(task, asOf, me?.staffMemberId ?? null))
}

/**
 * Reports a fault, in a room or nowhere in particular. Anyone on the floor
 * may: it asks its own permission, not the one for adding tasks.
 * `clientRequestId` is made once per opened form.
 */
export async function reportFault(input: { unitId: string; clientRequestId: string; title: string; detail?: string; priority: TaskView['priority']; roomId?: string }): Promise<TaskView> {
  const task = await withSentences(
    () =>
      apiPost<TaskResponse>(`${base(input.unitId)}/faults`, {
        clientRequestId: input.clientRequestId,
        title: input.title,
        priority: input.priority,
        ...(input.detail === undefined || input.detail === '' ? {} : { detail: input.detail }),
        ...(input.roomId === undefined ? {} : { about: [{ kind: 'room', id: input.roomId }] }),
      }),
    REFUSALS,
  )
  return viewOfAnswer(task)
}

/** The rooms a fault can be reported against, by number. For a form that asks which room. */
export async function listMaintenanceRooms(unitId: string): Promise<{ id: string; number: string; floor: number }[]> {
  const rooms = await listRooms(unitId)
  return rooms.map((room) => ({ id: room.id, number: room.number, floor: room.floor })).sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }))
}

/**
 * The shift handover (apps/api, ADR 0028, "Handover notes"): what the shift
 * that is ending tells the next one. A note is written once and marked as
 * read once, by one person.
 *
 * A note belongs to a department, which the original's does not: a reader
 * gets the notes of the departments they work in, and whoever runs the
 * venue gets all of them. The server makes that cut; nothing here does.
 */

/** Who the seed writes as (`SYSTEM_ACTOR_ID` in packages/core). */
const SYSTEM_USER = '00000000-0000-0000-0000-000000000001'
export const nameOfWriter = (id: string, name: string | null): string => name ?? (id === SYSTEM_USER ? 'Sample data' : 'A colleague')

export interface HandoverView {
  id: string
  at: Date
  by: string
  /** The user who wrote it. */
  writtenBy: string
  /** Whose handover it is, as the screens name the department. */
  department: string
  shift: string
  text: string
  acknowledgedBy?: string
  acknowledgedAt?: Date
}

export interface HandoverListView {
  /** Newest first. */
  notes: HandoverView[]
  /** The departments the reader may write a note for, as the screens name them; `all` for any. */
  writesFor: 'all' | string[]
}

const handoverViewOf = (note: HandoverNoteResponse): HandoverView => ({
  id: note.id,
  at: new Date(note.writtenAt),
  by: nameOfWriter(note.writtenBy, note.writtenByName),
  writtenBy: note.writtenBy,
  department: departmentLabel(note.department),
  shift: note.shift,
  text: note.text,
  ...(note.acknowledgedBy === null ? {} : { acknowledgedBy: nameOfWriter(note.acknowledgedBy, note.acknowledgedByName) }),
  ...(note.acknowledgedAt === null ? {} : { acknowledgedAt: new Date(note.acknowledgedAt) }),
})

const HANDOVER_REFUSALS = {
  handover_note_not_found: 'This note is no longer on your list.',
  department_required: 'Choose the department the note is for.',
  no_department: 'Your role works in no department here, so there is no handover to write for.',
  not_permitted: 'You can write a handover note only for your own department.',
  module_not_enabled: 'Tasks are switched off for this property.',
  BusinessUnitInactive: 'This property is closed.',
} as const

/** Of a reader's notes, those of one department (named as the server names it) that nobody has read yet. */
export const unreadHandoversOf = (list: HandoverListView, department: string): HandoverView[] => list.notes.filter((note) => !note.acknowledgedBy && note.department === departmentLabel(department))

/** The server's answer as the Handover tab reads it. */
export const handoverListViewOf = (answer: HandoverNotesResponse): HandoverListView => ({
  notes: answer.notes.map(handoverViewOf),
  writesFor: answer.departments === 'all' ? 'all' : answer.departments.map(departmentLabel),
})

/** The handover notes the reader may see: those nobody has read yet, and those of the last seven days. */
export async function listHandovers(unitId: string): Promise<HandoverListView> {
  return handoverListViewOf(await apiGet<HandoverNotesResponse>(`${base(unitId)}/handover`))
}

/**
 * Writes a handover note for the next shift. `department` is a label the
 * screen offered, and is left out by a reader who works in one department.
 * `clientRequestId` is made once per opened form.
 */
export async function addHandover(input: { unitId: string; clientRequestId: string; shift: string; text: string; department?: string }): Promise<HandoverView> {
  const department = input.department === undefined ? undefined : departmentKey(input.department)
  const note = await withSentences(
    () =>
      apiPost<HandoverNoteResponse>(`${base(input.unitId)}/handover`, {
        clientRequestId: input.clientRequestId,
        shift: input.shift,
        text: input.text,
        ...(department === undefined ? {} : { department }),
      }),
    HANDOVER_REFUSALS,
  )
  return handoverViewOf(note)
}

/** Marks a handover note as read. A note someone read already comes back as it is, with that reader. */
export async function acknowledgeHandover(unitId: string, noteId: string): Promise<HandoverView> {
  return handoverViewOf(await withSentences(() => apiPost<HandoverNoteResponse>(`${base(unitId)}/handover/${encodeURIComponent(noteId)}/acknowledge`, {}), HANDOVER_REFUSALS))
}
