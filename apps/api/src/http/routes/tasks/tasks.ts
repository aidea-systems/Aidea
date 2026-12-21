import type { ModuleRegistry } from '@bi/core';
import type { Database } from '@bi/db';
import type { ModuleSwitchDeps } from '@bi/org';
import type { TasksDeps } from '@bi/tasks';
import type { FastifyPluginAsync } from 'fastify';
import { registerModuleGuard } from '../../lib/module-guard.js';
import type { TasksRouteContext } from './context.js';
import { registerFaultRoutes } from './faults.js';
import { registerHandoverRoutes } from './handover.js';
import { registerMyTaskRoutes } from './mine.js';
import { registerTaskRoutes } from './task-routes.js';
import { registerTemplateRoutes } from './templates.js';

/**
 * The tasks module's routes. See docs/modules/tasks.md and ADR 0028.
 *
 * Everything sits under `/v1/business-units/:unitId/tasks/` and behind
 * the module guard for `tasks` (ADR 0018), so before any handler here
 * runs the business unit exists in the caller's tenant and the module
 * is switched on for it. Switched off, every route answers
 * `403 module_not_enabled`, reads included; the tasks stay.
 *
 * The handlers take the business unit from the guard, never from a
 * request body.
 */
export interface TasksRoutesOptions {
  userDb: Database;
  /** The module registry, for the guard. */
  guardDeps: ModuleSwitchDeps;
  /** The same registry, for checking that what a task is about belongs to a module that is on. */
  modules: ModuleRegistry;
  /** What tasks needs from `org`, and the clock, wired by the composition root. */
  deps: TasksDeps;
}

export const tasksRoutes: FastifyPluginAsync<TasksRoutesOptions> = async (app, opts) => {
  const makeGuard = registerModuleGuard(app, { userDb: opts.userDb, deps: opts.guardDeps });
  const context: TasksRouteContext = {
    userDb: opts.userDb,
    deps: opts.deps,
    modules: opts.modules,
    guard: makeGuard('tasks'),
  };
  registerTemplateRoutes(app, context);
  registerTaskRoutes(app, context);
  registerFaultRoutes(app, context);
  registerMyTaskRoutes(app, context);
  registerHandoverRoutes(app, context);
};
