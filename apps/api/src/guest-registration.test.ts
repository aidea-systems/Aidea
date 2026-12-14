import { describe, expect, it } from 'vitest';
import { createGuestRegistration, guestRegistrationModeFromEnv } from './guest-registration.js';

describe('guestRegistrationModeFromEnv', () => {
  it('is the simulator when nothing is said outside production', () => {
    for (const nodeEnv of [undefined, 'development', 'test']) {
      expect(guestRegistrationModeFromEnv({ nodeEnv, mode: undefined })).toBe('simulated');
      expect(guestRegistrationModeFromEnv({ nodeEnv, mode: '' })).toBe('simulated');
    }
  });

  it('accepts the simulator by name, production included', () => {
    expect(guestRegistrationModeFromEnv({ nodeEnv: 'production', mode: 'simulated' })).toBe(
      'simulated',
    );
  });

  it('refuses to boot in production when the mode is not given', () => {
    expect(() => guestRegistrationModeFromEnv({ nodeEnv: 'production', mode: undefined })).toThrow(
      /BI_GUEST_REGISTRATION_MODE must be set/,
    );
  });

  it('refuses a mode it does not know, in every environment', () => {
    for (const nodeEnv of [undefined, 'development', 'production']) {
      for (const mode of ['evisitor', 'test', 'Simulated', 'off']) {
        expect(() => guestRegistrationModeFromEnv({ nodeEnv, mode }), mode).toThrow(
          /is not a known mode/,
        );
      }
    }
  });

  it('gives the simulator for the simulated mode', () => {
    expect(createGuestRegistration('simulated', { clock: () => new Date() }).mode).toBe(
      'simulated',
    );
  });
});
