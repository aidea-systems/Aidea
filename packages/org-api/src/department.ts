/**
 * The departments a venue's work is divided into (ADR 0028, decision
 * 5). A closed list, the same for every venue: the union of what the
 * screens' applications list for a hotel, a restaurant and a cafe. A
 * screen offers the ones its application has.
 *
 * It is here, in the organisation's public types, because who works in
 * which department is the organisation's matter: a staff record will
 * carry one. Until it does, the modules that route work by department
 * are told a person's departments by their caller.
 *
 * Read by the `tasks` module, whose database checks a task's, a
 * template's and a handover note's department against the same list
 * (tasks migrations 0000 and 0002: `tasks_department_check`,
 * `task_templates_department_check`, `handover_notes_department_check`):
 * adding one is a change here and a migration that recreates those
 * CHECKs.
 */
export const DEPARTMENTS = [
  'management',
  'front-office',
  'housekeeping',
  'maintenance',
  'sales',
  'finance',
  'security',
  'service',
  'kitchen',
  'bar',
] as const;
export type Department = (typeof DEPARTMENTS)[number];

/** Is this one of the departments? Strict: no trimming, no case folding. */
export function isDepartment(value: string): value is Department {
  return (DEPARTMENTS as readonly string[]).includes(value);
}
