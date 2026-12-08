import { describe, expect, it } from 'vitest';
import { createFiscalization, fiscalizationModeFromEnv } from './fiscalization.js';

describe('fiscalizationModeFromEnv', () => {
  it('is the simulator when nothing is said outside production', () => {
    for (const nodeEnv of [undefined, 'development', 'test']) {
      expect(fiscalizationModeFromEnv({ nodeEnv, mode: undefined })).toBe('simulated');
      expect(fiscalizationModeFromEnv({ nodeEnv, mode: '' })).toBe('simulated');
    }
  });

  it('accepts the simulator when it is asked for by name, production included', () => {
    expect(fiscalizationModeFromEnv({ nodeEnv: 'production', mode: 'simulated' })).toBe(
      'simulated',
    );
    expect(fiscalizationModeFromEnv({ nodeEnv: 'development', mode: 'simulated' })).toBe(
      'simulated',
    );
  });

  it('refuses to boot in production when the mode is not given', () => {
    expect(() => fiscalizationModeFromEnv({ nodeEnv: 'production', mode: undefined })).toThrow(
      /BI_FISCALIZATION_MODE must be set/,
    );
    expect(() => fiscalizationModeFromEnv({ nodeEnv: 'production', mode: '' })).toThrow(
      /BI_FISCALIZATION_MODE must be set/,
    );
  });

  it('refuses a mode it does not know, in every environment', () => {
    for (const nodeEnv of [undefined, 'development', 'production']) {
      for (const mode of ['production', 'test', 'Simulated', 'simulated ', 'off']) {
        expect(() => fiscalizationModeFromEnv({ nodeEnv, mode }), mode).toThrow(
          /is not a known mode/,
        );
      }
    }
  });
});

describe('createFiscalization', () => {
  it('builds the port whose mode is the one asked for', () => {
    const port = createFiscalization('simulated', { clock: () => new Date() });
    expect(port.mode).toBe('simulated');
  });
});
