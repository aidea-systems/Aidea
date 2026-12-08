import {
  FISCAL_MODES,
  type FiscalMode,
  type FiscalizationPort,
  createSimulatedFiscalization,
} from '@bi/till';

/** The environment variable that says which fiscalization runs. */
export const FISCALIZATION_MODE_ENV = 'BI_FISCALIZATION_MODE';

/**
 * Which fiscalization the process runs with, from its environment
 * (ADR 0022, decision 6: explicit configuration, no fallback).
 *
 *   - A value that is not a known mode refuses to boot. A typo must not
 *     quietly become the simulator.
 *   - In production the mode must be given. Leaving it out must not
 *     quietly become the simulator either: someone has to have written
 *     down that receipts are not being sent to the tax authority.
 *   - Outside production, no value means `simulated`.
 *
 * `simulated` is the only mode so far. The tax authority's test and
 * production environments are added here together with their clients.
 */
export function fiscalizationModeFromEnv(env: {
  nodeEnv: string | undefined;
  mode: string | undefined;
}): FiscalMode {
  const raw = env.mode === undefined || env.mode === '' ? undefined : env.mode;
  if (raw === undefined) {
    if (env.nodeEnv === 'production') {
      throw new Error(
        `Refusing to boot: ${FISCALIZATION_MODE_ENV} must be set when NODE_ENV=production. Known modes: ${FISCAL_MODES.join(', ')}. With "simulated", no receipt is sent to the tax authority.`,
      );
    }
    return 'simulated';
  }
  const mode = FISCAL_MODES.find((m) => m === raw);
  if (mode === undefined) {
    throw new Error(
      `Refusing to boot: ${FISCALIZATION_MODE_ENV}="${raw}" is not a known mode. Known modes: ${FISCAL_MODES.join(', ')}.`,
    );
  }
  return mode;
}

/** The implementation of the fiscalization port for a mode. */
export function createFiscalization(
  mode: FiscalMode,
  deps: { clock: () => Date },
): FiscalizationPort {
  switch (mode) {
    case 'simulated':
      return createSimulatedFiscalization(deps);
  }
}
