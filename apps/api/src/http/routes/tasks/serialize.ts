import type { MyTasks, TaskLink, TaskTemplate, TaskWithDetails } from '@bi/tasks';

/**
 * How tasks go out on the wire. Moments are ISO strings; the server
 * says when a task is due and leaves "overdue" to whoever reads it,
 * with the clock they read it by.
 */

const iso = (moment: Date | null): string | null => (moment === null ? null : moment.toISOString());

export function serializeTaskTemplate(template: TaskTemplate): Record<string, unknown> {
  return {
    id: template.id,
    businessUnitId: template.businessUnitId,
    title: template.title,
    department: template.department,
    priority: template.priority,
    dueInMinutes: template.dueInMinutes,
    sortOrder: template.sortOrder,
  };
}

/** A link as a screen reads it: `module` and `kind` say what it is, `label` what to show. */
const serializeLink = (link: TaskLink): Record<string, unknown> => ({
  module: link.moduleKey,
  kind: link.kind,
  id: link.refId,
  label: link.label,
});

/**
 * One task with what it is about and who has it. `links` are the ones
 * the reader may see: the caller says which (`http/lib/task-subjects.ts`).
 */
export function serializeTask(
  entry: TaskWithDetails,
  links: readonly TaskLink[],
): Record<string, unknown> {
  const { task } = entry;
  return {
    id: task.id,
    businessUnitId: task.businessUnitId,
    title: task.title,
    detail: task.detail,
    department: task.department,
    priority: task.priority,
    source: task.source,
    templateId: task.templateId,
    status: task.status,
    dueAt: task.dueAt.toISOString(),
    assigneeStaffMemberId: task.assigneeStaffMemberId,
    assigneeName: entry.assigneeName,
    startedAt: iso(task.startedAt),
    completedAt: iso(task.completedAt),
    completedBy: task.completedBy,
    cancelledAt: iso(task.cancelledAt),
    cancelledBy: task.cancelledBy,
    cancellationReason: task.cancellationReason,
    links: links.map(serializeLink),
    history: task.statusHistory.map((event) => ({
      status: event.status,
      at: event.at.toISOString(),
      by: event.by,
    })),
    createdBy: task.createdBy,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

/** A person's own tasks, each with the links a person doing the work may see. */
export function serializeMyTasks(
  mine: MyTasks,
  departments: readonly string[],
  linksOf: (links: readonly TaskLink[]) => readonly TaskLink[],
): Record<string, unknown> {
  return {
    staffMember: mine.staffMember,
    departments,
    tasks: mine.tasks.map((entry) => serializeTask(entry, linksOf(entry.links))),
  };
}
