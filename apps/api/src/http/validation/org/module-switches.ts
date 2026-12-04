import {
  type BusinessUnitId,
  type InvalidIdError,
  isModuleKey,
  isOk,
  parseBusinessUnitId,
} from '@bi/core';
import { z } from 'zod';

/**
 * Path parameters for /v1/business-units/:id/modules/:moduleKey/...
 *
 * `moduleKey` is checked for shape only (lower-case kebab-case). Whether
 * such a module exists is the service's question, answered against the
 * module registry.
 */
export type ParsedModuleSwitchPath =
  | { kind: 'ok'; id: BusinessUnitId; moduleKey: string }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_business_unit_id'; details: InvalidIdError }
  | { kind: 'invalid_module_key'; input: string };

export function parseModuleSwitchPath(raw: unknown): ParsedModuleSwitchPath {
  const shape = z.object({ id: z.string(), moduleKey: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseBusinessUnitId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_business_unit_id', details: idResult.error };
  if (!isModuleKey(shape.data.moduleKey)) {
    return { kind: 'invalid_module_key', input: shape.data.moduleKey };
  }
  return { kind: 'ok', id: idResult.value, moduleKey: shape.data.moduleKey };
}
