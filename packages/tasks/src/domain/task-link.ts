import { isValidUuid } from '@bi/core';
import type { taskLinks } from '../infrastructure/db/tables/task-links.js';

/**
 * The shape of a link's kind, and of the owning module's key. Paired
 * with the DB CHECKs `task_links_kind_format_check` and
 * `task_links_module_key_format_check` in migration 0000; the module
 * key's shape is `MODULE_KEY_PATTERN` in `@bi/core`, restated here
 * because that constant is not exported.
 */
export const TASK_LINK_KIND_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const TASK_LINK_KIND_MAX_LENGTH = 40;

/** Longest label of a link. Paired with the DB CHECK `task_links_label_check`. */
export const TASK_LINK_LABEL_MAX_LENGTH = 60;

/**
 * One thing a task is about, owned by another module
 * (docs/modules/tasks.md, "What a task is about"; ADR 0028).
 *
 * `label` is what a screen shows for it: a room's number, a
 * reservation's number. A fact of the thing, never a sentence.
 */
export type TaskLink = {
  readonly moduleKey: string;
  readonly kind: string;
  /** The thing's id in its own module. Not checked here against anything. */
  readonly refId: string;
  readonly label: string | null;
};

/** What `listTasks` is asked for when it is asked about one thing. */
export type TaskSubject = Pick<TaskLink, 'moduleKey' | 'kind' | 'refId'>;

/**
 * Is this link well formed? The shape only: that the thing exists and
 * may be linked is the caller's to check (ADR 0028, decision 3).
 */
export function isWellFormedTaskLink(link: TaskLink): boolean {
  if (!TASK_LINK_KIND_PATTERN.test(link.moduleKey)) return false;
  if (!TASK_LINK_KIND_PATTERN.test(link.kind) || link.kind.length > TASK_LINK_KIND_MAX_LENGTH) {
    return false;
  }
  if (!isValidUuid(link.refId)) return false;
  if (link.label === null) return true;
  return (
    link.label === link.label.trim() &&
    link.label.length >= 1 &&
    link.label.length <= TASK_LINK_LABEL_MAX_LENGTH
  );
}

/** Do two of these links have the same module and kind? A task has one of a kind at most. */
export function hasDuplicateKind(links: readonly TaskLink[]): boolean {
  const seen = new Set<string>();
  for (const link of links) {
    const key = `${link.moduleKey}/${link.kind}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

export function rowToTaskLink(row: typeof taskLinks.$inferSelect): TaskLink {
  return { moduleKey: row.moduleKey, kind: row.kind, refId: row.refId, label: row.label };
}
