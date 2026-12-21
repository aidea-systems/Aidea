import {
  type InvalidIdError,
  type Result,
  type StaffMemberId,
  type TaskTemplateId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseStaffMemberId,
  parseTaskTemplateId,
} from '@bi/core';
import { DEPARTMENTS, type Department } from '@bi/org';
import {
  HANDOVER_SHIFT_MAX_LENGTH,
  HANDOVER_TEXT_MAX_LENGTH,
  TASK_CANCELLATION_REASON_MAX_LENGTH,
  TASK_DETAIL_MAX_LENGTH,
  TASK_DUE_IN_MINUTES_MAX,
  TASK_PRIORITIES,
  TASK_SOURCES,
  TASK_TITLE_MAX_LENGTH,
  type TaskContent,
  type TaskPriority,
  type TaskSource,
  type UpdatableTaskTemplateFields,
} from '@bi/tasks';
import { z } from 'zod';
import { type AboutInput, TASK_SUBJECT_KINDS } from '../../lib/task-subjects.js';

/**
 * Request validation for tasks, in the usual two stages: Zod for shape,
 * then the domain parsers for ids. Text is trimmed here; the services
 * take it trimmed.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

export type ParsedIdParam<Id> =
  | { kind: 'ok'; id: Id }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; details: InvalidIdError };

/** The `:id` of a path, lifted into its branded type. */
export function parseIdParam<Id>(
  raw: unknown,
  parseId: (input: string) => Result<Id, InvalidIdError>,
): ParsedIdParam<Id> {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', details: id.error };
  return { kind: 'ok', id: id.value };
}

const aboutSchema = z.object({ kind: z.enum(TASK_SUBJECT_KINDS), id: z.string() }).strict();

// -----------------------------------------------------------------------------
// POST .../tasks/tasks
// -----------------------------------------------------------------------------

// Either `templateId`, or all of `title`, `department`, `priority` and
// `dueInMinutes`: the schema takes each as optional and the second
// stage says which of the two the body is.
const createBodySchema = z
  .object({
    clientRequestId: z.string(),
    templateId: z.string().optional(),
    title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH).optional(),
    department: z.enum(DEPARTMENTS).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    dueInMinutes: z.number().int().min(1).max(TASK_DUE_IN_MINUTES_MAX).optional(),
    detail: z.string().trim().min(1).max(TASK_DETAIL_MAX_LENGTH).optional(),
    assigneeStaffMemberId: z.string().optional(),
    about: z.array(aboutSchema).max(TASK_SUBJECT_KINDS.length).optional(),
  })
  .strict();

export type CreateTaskBody = {
  clientRequestId: string;
  what: TaskContent;
  detail?: string;
  assigneeStaffMemberId?: StaffMemberId;
  about: AboutInput[];
};

/**
 *   - `InvalidTaskContent`: neither a template alone nor a task said in
 *     full (title, department, priority and due time, all four).
 */
export type CreateTaskBodyError =
  | InvalidBody
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'InvalidTaskContent' }
  | { kind: 'InvalidTemplateId'; details: InvalidIdError }
  | { kind: 'InvalidStaffMemberId'; details: InvalidIdError };

export function parseCreateTaskBody(raw: unknown): Result<CreateTaskBody, CreateTaskBodyError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });

  const typed = [b.title, b.department, b.priority, b.dueInMinutes];
  let what: TaskContent;
  if (b.templateId !== undefined) {
    if (typed.some((value) => value !== undefined)) return err({ kind: 'InvalidTaskContent' });
    const templateId: Result<TaskTemplateId, InvalidIdError> = parseTaskTemplateId(b.templateId);
    if (!isOk(templateId)) return err({ kind: 'InvalidTemplateId', details: templateId.error });
    what = { templateId: templateId.value };
  } else if (
    b.title !== undefined &&
    b.department !== undefined &&
    b.priority !== undefined &&
    b.dueInMinutes !== undefined
  ) {
    what = {
      title: b.title,
      department: b.department,
      priority: b.priority,
      dueInMinutes: b.dueInMinutes,
    };
  } else {
    return err({ kind: 'InvalidTaskContent' });
  }

  let assigneeStaffMemberId: StaffMemberId | undefined;
  if (b.assigneeStaffMemberId !== undefined) {
    const id = parseStaffMemberId(b.assigneeStaffMemberId);
    if (!isOk(id)) return err({ kind: 'InvalidStaffMemberId', details: id.error });
    assigneeStaffMemberId = id.value;
  }

  return ok({
    clientRequestId: b.clientRequestId,
    what,
    ...(b.detail === undefined ? {} : { detail: b.detail }),
    ...(assigneeStaffMemberId === undefined ? {} : { assigneeStaffMemberId }),
    about: b.about ?? [],
  });
}

// -----------------------------------------------------------------------------
// GET .../tasks/tasks
// -----------------------------------------------------------------------------

// `aboutKind` and `aboutId` both or neither: a kind without an id asks
// about nothing. `source` narrows either list: `maintenance` is a
// venue's faults.
const listQuerySchema = z
  .object({
    aboutKind: z.enum(TASK_SUBJECT_KINDS).optional(),
    aboutId: z.string().optional(),
    source: z.enum(TASK_SOURCES).optional(),
  })
  .strict()
  .refine((q) => (q.aboutKind === undefined) === (q.aboutId === undefined), {
    message: 'aboutKind and aboutId go together',
  });

export function parseListTasksQuery(
  raw: unknown,
): Result<{ about?: AboutInput; source?: TaskSource }, InvalidBody> {
  const shape = listQuerySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const { aboutKind, aboutId, source } = shape.data;
  return ok({
    ...(aboutKind === undefined || aboutId === undefined
      ? {}
      : { about: { kind: aboutKind, id: aboutId } }),
    ...(source === undefined ? {} : { source }),
  });
}

// -----------------------------------------------------------------------------
// POST .../tasks/faults
// -----------------------------------------------------------------------------

// A fault is about a room or about nothing: a stay is not something
// that breaks.
const faultBodySchema = z
  .object({
    clientRequestId: z.string(),
    title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
    detail: z.string().trim().min(1).max(TASK_DETAIL_MAX_LENGTH).optional(),
    priority: z.enum(TASK_PRIORITIES),
    about: z
      .array(z.object({ kind: z.literal('room'), id: z.string() }).strict())
      .max(1)
      .optional(),
  })
  .strict();

export type ReportFaultBody = {
  clientRequestId: string;
  title: string;
  detail?: string;
  priority: TaskPriority;
  about: AboutInput[];
};

export function parseReportFaultBody(
  raw: unknown,
): Result<ReportFaultBody, InvalidBody | { kind: 'InvalidClientRequestId' }> {
  const shape = faultBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  return ok({
    clientRequestId: b.clientRequestId,
    title: b.title,
    ...(b.detail === undefined ? {} : { detail: b.detail }),
    priority: b.priority,
    about: b.about ?? [],
  });
}

// -----------------------------------------------------------------------------
// POST .../tasks/handover
// -----------------------------------------------------------------------------

// `department` may be left out by someone who works in exactly one: the
// route fills it in. The issues of a refused body name a field and
// never repeat the text, which can name a guest.
const handoverBodySchema = z
  .object({
    clientRequestId: z.string(),
    department: z.enum(DEPARTMENTS).optional(),
    shift: z.string().trim().min(1).max(HANDOVER_SHIFT_MAX_LENGTH),
    text: z.string().trim().min(1).max(HANDOVER_TEXT_MAX_LENGTH),
  })
  .strict();

export type WriteHandoverBody = {
  clientRequestId: string;
  department?: Department;
  shift: string;
  text: string;
};

export function parseWriteHandoverBody(
  raw: unknown,
): Result<WriteHandoverBody, InvalidBody | { kind: 'InvalidClientRequestId' }> {
  const shape = handoverBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  return ok({
    clientRequestId: b.clientRequestId,
    ...(b.department === undefined ? {} : { department: b.department }),
    shift: b.shift,
    text: b.text,
  });
}

// -----------------------------------------------------------------------------
// POST .../tasks/tasks/:id/assign
// -----------------------------------------------------------------------------

// `null` gives the task to nobody. The key must be there: a body
// without it says nothing about who.
const assignBodySchema = z.object({ staffMemberId: z.string().nullable() }).strict();

export function parseAssignTaskBody(
  raw: unknown,
): Result<
  { staffMemberId: StaffMemberId | null },
  InvalidBody | { kind: 'InvalidStaffMemberId'; details: InvalidIdError }
> {
  const shape = assignBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  if (shape.data.staffMemberId === null) return ok({ staffMemberId: null });
  const id = parseStaffMemberId(shape.data.staffMemberId);
  if (!isOk(id)) return err({ kind: 'InvalidStaffMemberId', details: id.error });
  return ok({ staffMemberId: id.value });
}

// -----------------------------------------------------------------------------
// POST .../tasks/tasks/:id/cancel
// -----------------------------------------------------------------------------

const cancelBodySchema = z
  .object({ reason: z.string().trim().min(1).max(TASK_CANCELLATION_REASON_MAX_LENGTH) })
  .strict();

export function parseCancelTaskBody(raw: unknown): Result<{ reason: string }, InvalidBody> {
  const shape = cancelBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok({ reason: shape.data.reason });
}

// -----------------------------------------------------------------------------
// The venue's templates: GET (query), POST, PATCH .../tasks/templates
// -----------------------------------------------------------------------------

const listTemplatesQuerySchema = z
  .object({
    includeInactive: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .strict();

export function parseListTemplatesQuery(
  raw: unknown,
): Result<{ includeInactive: boolean }, InvalidBody> {
  const shape = listTemplatesQuerySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok({ includeInactive: shape.data.includeInactive });
}

const templateFields = {
  title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
  department: z.enum(DEPARTMENTS),
  priority: z.enum(TASK_PRIORITIES),
  dueInMinutes: z.number().int().min(1).max(TASK_DUE_IN_MINUTES_MAX),
  sortOrder: z.number().int().min(0),
};

const createTemplateBodySchema = z
  .object({ ...templateFields, sortOrder: templateFields.sortOrder.optional() })
  .strict();

export type CreateTemplateBody = {
  title: string;
  department: Department;
  priority: TaskPriority;
  dueInMinutes: number;
  sortOrder?: number;
};

/** The venue comes from the path, never from the body: the schema is strict. */
export function parseCreateTemplateBody(raw: unknown): Result<CreateTemplateBody, InvalidBody> {
  const shape = createTemplateBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const { sortOrder, ...rest } = shape.data;
  return ok({ ...rest, ...(sortOrder === undefined ? {} : { sortOrder }) });
}

const updateTemplateBodySchema = z.object(templateFields).partial().strict();

/** Any of the fields; none is a body that changes nothing (ADR 0013). */
export function parseUpdateTemplateBody(
  raw: unknown,
): Result<Partial<UpdatableTaskTemplateFields>, InvalidBody> {
  const shape = updateTemplateBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  return ok({
    ...(b.title === undefined ? {} : { title: b.title }),
    ...(b.department === undefined ? {} : { department: b.department }),
    ...(b.priority === undefined ? {} : { priority: b.priority }),
    ...(b.dueInMinutes === undefined ? {} : { dueInMinutes: b.dueInMinutes }),
    ...(b.sortOrder === undefined ? {} : { sortOrder: b.sortOrder }),
  });
}
