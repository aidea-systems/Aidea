import { isOk, match } from '@bi/core';
import type { Database } from '@bi/db';
import {
  type ModuleState,
  type ModuleSwitchDeps,
  type Preset,
  disableModule,
  enableModule,
  getModuleStates,
} from '@bi/org';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import { parseBusinessUnitIdPathParam } from '../../validation/org/business-units.js';
import {
  type ParsedModuleSwitchPath,
  parseModuleSwitchPath,
} from '../../validation/org/module-switches.js';

/**
 * Module switches and presets (org module, ADR 0018). See "Module switch"
 * and "Preset" in docs/modules/org.md.
 *
 * Endpoints:
 *   GET  /v1/business-units/:id/modules
 *   POST /v1/business-units/:id/modules/:moduleKey/enable
 *   POST /v1/business-units/:id/modules/:moduleKey/disable
 *   GET  /v1/presets
 *
 * The two POSTs take an optional `{ "reason": "..." }` body, are
 * idempotent, and answer with the unit's full module list, like the
 * deactivate/reactivate routes of ADR 0013.
 *
 * Domain errors map to:
 *   400 - malformed id, module key or body
 *   404 - business unit not found or in another tenant; module key that
 *         is not a registered module
 *   409 - always-on module, inactive business unit, a dependency that is
 *         off, or a dependent module that is still on
 */
export interface ModuleSwitchesRoutesOptions {
  userDb: Database;
  deps: ModuleSwitchDeps;
  presets: readonly Preset[];
}

export const moduleSwitchesRoutes: FastifyPluginAsync<ModuleSwitchesRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/presets', async (_request, reply) => {
    return reply.code(200).send({
      presets: opts.presets.map((p) => ({ key: p.key, name: p.name, modules: p.modules })),
    });
  });

  app.get('/v1/business-units/:id/modules', async (request, reply) => {
    const path = parseBusinessUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const result = await getModuleStates(opts.userDb, opts.deps, path.id);
    return match(result, {
      ok: (states) => reply.code(200).send(serializeModuleStates(states)),
      err: (e) => reply.code(404).send({ error: 'business_unit_not_found', ...e }),
    });
  });

  app.post('/v1/business-units/:id/modules/:moduleKey/enable', async (request, reply) => {
    const path = parseModuleSwitchPath(request.params);
    if (path.kind !== 'ok') return replyWithPathError(reply, path);
    const body = parseLifecycleBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }

    const result = await enableModule(
      opts.userDb,
      opts.deps,
      path.id,
      path.moduleKey,
      body.value.reason,
    );
    return match(result, {
      ok: (states) => reply.code(200).send(serializeModuleStates(states)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
            return reply.code(404).send({ error: 'business_unit_not_found', ...e });
          case 'UnknownModule':
            return reply.code(404).send({ error: 'module_not_found', ...e });
          case 'ModuleAlwaysOn':
          case 'BusinessUnitInactive':
          case 'DependenciesNotEnabled':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.post('/v1/business-units/:id/modules/:moduleKey/disable', async (request, reply) => {
    const path = parseModuleSwitchPath(request.params);
    if (path.kind !== 'ok') return replyWithPathError(reply, path);
    const body = parseLifecycleBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }

    const result = await disableModule(
      opts.userDb,
      opts.deps,
      path.id,
      path.moduleKey,
      body.value.reason,
    );
    return match(result, {
      ok: (states) => reply.code(200).send(serializeModuleStates(states)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
            return reply.code(404).send({ error: 'business_unit_not_found', ...e });
          case 'UnknownModule':
            return reply.code(404).send({ error: 'module_not_found', ...e });
          case 'ModuleAlwaysOn':
          case 'DependentModulesEnabled':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });
};

function replyWithPathError(
  reply: FastifyReply,
  path: Exclude<ParsedModuleSwitchPath, { kind: 'ok' }>,
): FastifyReply {
  switch (path.kind) {
    case 'invalid_path_param':
      return reply.code(400).send({ error: 'invalid_path_param' });
    case 'invalid_business_unit_id':
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    case 'invalid_module_key':
      return reply.code(400).send({ error: 'invalid_module_key', input: path.input });
  }
}

function serializeModuleStates(states: readonly ModuleState[]): Record<string, unknown> {
  return {
    modules: states.map((s) => ({
      key: s.key,
      alwaysOn: s.alwaysOn,
      enabled: s.enabled,
      dependsOn: s.dependsOn,
    })),
  };
}
