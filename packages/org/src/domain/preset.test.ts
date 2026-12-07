import { createModuleRegistry } from '@bi/core';
import { describe, expect, it } from 'vitest';
import type { Industry } from './industry.js';
import {
  InvalidPresetError,
  type Preset,
  presetModulesInOrder,
  validatePresets,
} from './preset.js';

const registry = createModuleRegistry([
  { key: 'financial', alwaysOn: true, dependsOn: [] },
  { key: 'org', alwaysOn: true, dependsOn: ['financial'] },
  { key: 'catalog', alwaysOn: false, dependsOn: ['org'] },
  { key: 'till', alwaysOn: false, dependsOn: ['catalog', 'financial', 'org'] },
  { key: 'table-service', alwaysOn: false, dependsOn: ['till'] },
]);

const preset = (key: Industry, modules: string[]): Preset => ({ key, name: key, modules });

/** One valid preset per industry, with `cafe` replaced by the one under test. */
const withCafe = (cafe: Preset[]): Preset[] => [
  preset('hotel', []),
  ...cafe,
  preset('restaurant', ['table-service', 'till', 'catalog']),
  preset('nightclub', ['catalog']),
];

describe('validatePresets', () => {
  it('accepts one well-formed preset per industry, including an empty one', () => {
    expect(() =>
      validatePresets(registry, withCafe([preset('cafe', ['catalog', 'till'])])),
    ).not.toThrow();
  });

  it.each<[string, Preset[], RegExp]>([
    ['an empty list', [], /Industry "hotel" has no preset/],
    ['an industry without a preset', withCafe([]), /Industry "cafe" has no preset/],
    [
      'an industry with two presets',
      withCafe([preset('cafe', []), preset('cafe', ['catalog'])]),
      /Preset "cafe" is defined twice/,
    ],
    [
      'a module listed twice',
      withCafe([preset('cafe', ['catalog', 'catalog'])]),
      /lists "catalog" twice/,
    ],
    [
      'a module that is not registered',
      withCafe([preset('cafe', ['inventory'])]),
      /"inventory", which is not a registered module/,
    ],
    [
      'an always-on module',
      withCafe([preset('cafe', ['org'])]),
      /"org", which is always on and has no switch/,
    ],
    [
      'a missing switchable dependency',
      withCafe([preset('cafe', ['till'])]),
      /lists "till" but not "catalog", which it depends on/,
    ],
    [
      'a missing dependency two levels down',
      withCafe([preset('cafe', ['table-service', 'catalog'])]),
      /lists "table-service" but not "till"/,
    ],
  ])('rejects %s', (_label, presets, message) => {
    expect(() => validatePresets(registry, presets)).toThrow(InvalidPresetError);
    expect(() => validatePresets(registry, presets)).toThrow(message);
  });
});

describe('presetModulesInOrder', () => {
  it('returns the modules with each one after its dependencies', () => {
    expect(
      presetModulesInOrder(registry, preset('restaurant', ['table-service', 'till', 'catalog'])),
    ).toEqual(['catalog', 'till', 'table-service']);
  });

  it('returns nothing for an empty preset', () => {
    expect(presetModulesInOrder(registry, preset('hotel', []))).toEqual([]);
  });
});
