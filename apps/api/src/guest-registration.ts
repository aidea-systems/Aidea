import {
  GUEST_REGISTRATION_MODES,
  type GuestRegistrationMode,
  type GuestRegistrationPort,
  createSimulatedGuestRegistration,
} from '@bi/accommodation';

/** The environment variable that says where a hotel's guests are reported. */
export const GUEST_REGISTRATION_MODE_ENV = 'BI_GUEST_REGISTRATION_MODE';

/**
 * Where guests are reported, from the process's environment (ADR 0027,
 * decision 6), by the rule fiscalization follows (`./fiscalization.ts`):
 *
 *   - a value that is not a known mode refuses to boot;
 *   - in production the mode must be given, so that someone has written
 *     down that guests are not being reported to eVisitor;
 *   - outside production, no value means `simulated`.
 *
 * `simulated` is the only mode. eVisitor's test and production
 * environments are added here together with their client.
 */
export function guestRegistrationModeFromEnv(env: {
  nodeEnv: string | undefined;
  mode: string | undefined;
}): GuestRegistrationMode {
  const raw = env.mode === undefined || env.mode === '' ? undefined : env.mode;
  if (raw === undefined) {
    if (env.nodeEnv === 'production') {
      throw new Error(
        `Refusing to boot: ${GUEST_REGISTRATION_MODE_ENV} must be set when NODE_ENV=production. Known modes: ${GUEST_REGISTRATION_MODES.join(', ')}. With "simulated", no guest is reported to eVisitor.`,
      );
    }
    return 'simulated';
  }
  const mode = GUEST_REGISTRATION_MODES.find((m) => m === raw);
  if (mode === undefined) {
    throw new Error(
      `Refusing to boot: ${GUEST_REGISTRATION_MODE_ENV}="${raw}" is not a known mode. Known modes: ${GUEST_REGISTRATION_MODES.join(', ')}.`,
    );
  }
  return mode;
}

/** The implementation of the guest registration port for a mode. */
export function createGuestRegistration(
  mode: GuestRegistrationMode,
  deps: { clock: () => Date },
): GuestRegistrationPort {
  switch (mode) {
    case 'simulated':
      return createSimulatedGuestRegistration(deps);
  }
}
