import { createModuleRegistry } from '@bi/core';
import { describe, expect, it } from 'vitest';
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

const preset = (key: string, modules: string[]): Preset => ({ key, name: key, modules });

describe('validatePresets', () => {
  it('accepts an empty list and well-formed presets', () => {
    expect(() => validatePresets(registry, [])).not.toThrow();
    expect(() =>
      validatePresets(registry, [
        preset('cafe-bar', ['catalog', 'till']),
        preset('restaurant', ['table-service', 'till', 'catalog']),
        preset('shop-window', ['catalog']),
        preset('nothing-yet', []),
      ]),
    ).not.toThrow();
  });

  it.each<[string, Preset[], RegExp]>([
    ['a malformed key', [preset('Cafe_Bar', [])], /Invalid preset key "Cafe_Bar"/],
    ['a key defined twice', [preset('cafe-bar', []), preset('cafe-bar', [])], /defined twice/],
    [
      'a module listed twice',
      [preset('cafe-bar', ['catalog', 'catalog'])],
      /lists "catalog" twice/,
    ],
    [
      'a module that is not registered',
      [preset('cafe-bar', ['inventory'])],
      /"inventory", which is not a registered module/,
    ],
    [
      'an always-on module',
      [preset('cafe-bar', ['org'])],
      /"org", which is always on and has no switch/,
    ],
    [
      'a missing switchable dependency',
      [preset('cafe-bar', ['till'])],
      /lists "till" but not "catalog", which it depends on/,
    ],
    [
      'a missing dependency two levels down',
      [preset('restaurant', ['table-service', 'catalog'])],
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
    expect(presetModulesInOrder(registry, preset('nothing-yet', []))).toEqual([]);
  });
});
