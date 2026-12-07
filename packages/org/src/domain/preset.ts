import type { ModuleRegistry } from '@bi/core';
import { INDUSTRIES, type Industry } from './industry.js';

/**
 * The starting set of modules for an industry. See "Preset" in
 * docs/modules/org.md.
 *
 * The list of presets is supplied by the composition root, because it
 * names modules that depend on `org`. This module owns the shape and the
 * rules a list must satisfy.
 */
export type Preset = {
  /** The industry this preset is for. */
  readonly key: Industry;
  /** Display name. */
  readonly name: string;
  /** Keys of the switchable modules the preset switches on. */
  readonly modules: readonly string[];
};

/**
 * Thrown when the preset list contradicts the module registry or the
 * list of industries. A programming error found at startup: the process
 * must not boot with a preset that could fail when applied, or with an
 * industry that has none.
 */
export class InvalidPresetError extends Error {
  override readonly name = 'InvalidPresetError' as const;
}

/**
 * Checks a preset list against the registry and the industries, or
 * throws `InvalidPresetError` when:
 *   - an industry has no preset, or has two (the `Preset` type already
 *     rules out a preset for anything that is not an industry);
 *   - a preset lists a module twice, or one that is not registered;
 *   - a preset lists an always-on module (those have no switch);
 *   - a preset leaves out a switchable module that one of its modules
 *     depends on, so applying it would fail on a dependency.
 *
 * `createBusinessUnit` relies on the first rule: it applies the preset
 * of the unit's industry without a way to report that there is none.
 */
export function validatePresets(registry: ModuleRegistry, presets: readonly Preset[]): void {
  const seen = new Set<string>();
  for (const preset of presets) {
    if (seen.has(preset.key)) {
      throw new InvalidPresetError(`Preset "${preset.key}" is defined twice`);
    }
    seen.add(preset.key);

    const included = new Set<string>();
    for (const moduleKey of preset.modules) {
      if (included.has(moduleKey)) {
        throw new InvalidPresetError(`Preset "${preset.key}" lists "${moduleKey}" twice`);
      }
      included.add(moduleKey);
    }

    for (const moduleKey of preset.modules) {
      const definition = registry.get(moduleKey);
      if (definition === undefined) {
        throw new InvalidPresetError(
          `Preset "${preset.key}" lists "${moduleKey}", which is not a registered module`,
        );
      }
      if (definition.alwaysOn) {
        throw new InvalidPresetError(
          `Preset "${preset.key}" lists "${moduleKey}", which is always on and has no switch`,
        );
      }
      for (const dependencyKey of definition.dependsOn) {
        const dependency = registry.get(dependencyKey);
        if (dependency !== undefined && !dependency.alwaysOn && !included.has(dependencyKey)) {
          throw new InvalidPresetError(
            `Preset "${preset.key}" lists "${moduleKey}" but not "${dependencyKey}", which it depends on`,
          );
        }
      }
    }
  }

  for (const industry of INDUSTRIES) {
    if (!seen.has(industry)) {
      throw new InvalidPresetError(`Industry "${industry}" has no preset`);
    }
  }
}

/**
 * A preset's modules in the order they can be switched on: each one after
 * the modules it depends on. Assumes the preset passed `validatePresets`.
 */
export function presetModulesInOrder(registry: ModuleRegistry, preset: Preset): string[] {
  const wanted = new Set(preset.modules);
  return registry.ordered.filter((d) => wanted.has(d.key)).map((d) => d.key);
}
