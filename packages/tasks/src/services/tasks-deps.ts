import type { BusinessUnitLookup, StaffDirectory } from '@bi/org-api';

/**
 * Everything the tasks module needs from outside itself, supplied by
 * the composition root (ADR 0018): `org` through its `-api` package,
 * and a clock.
 *
 * Each service names the part it uses (`Pick<TasksDeps, ...>`), so a
 * test wires only what the service under test touches.
 */
export type TasksDeps = {
  /** The server's time. When a task is due, and "today" at a venue, come from here. */
  clock: () => Date;
  businessUnits: BusinessUnitLookup;
  /** Who works at a venue, for giving a task to someone. */
  staff: StaffDirectory;
};
