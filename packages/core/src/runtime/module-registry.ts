/**
 * Module registry (ADR 0018).
 *
 * Every module declares a `ModuleDefinition`. The composition root builds
 * one registry from all of them at startup; the registry checks that the
 * declarations are consistent and gives the dependency order that
 * migrations, and later route registration and the per-business-unit
 * switches, rely on.
 *
 * This file is deliberately free of database and HTTP types so that
 * `@bi/core` stays dependency-free. What a module contributes beyond its
 * identity (its migrations, its routes) is wired next to the registry in
 * the composition root, keyed by `ModuleDefinition.key`.
 */

export type ModuleDefinition = {
  /** Lower-case kebab-case, e.g. `financial`, `table-service`. */
  readonly key: string;
  /**
   * `true` for modules every tenant always has (`financial`, `org`).
   * `false` for capabilities that are switched on per business unit.
   */
  readonly alwaysOn: boolean;
  /** Keys of the modules this one calls or holds foreign keys to. */
  readonly dependsOn: readonly string[];
};

export type ModuleRegistry = {
  /**
   * Every module, each one after all the modules it depends on. Among
   * modules with no ordering constraint between them, the order in which
   * they were registered is kept.
   */
  readonly ordered: readonly ModuleDefinition[];
  /** The module with this key, or `undefined` if none is registered. */
  get(key: string): ModuleDefinition | undefined;
  /** Modules that directly depend on `key`, in registry order. */
  dependentsOf(key: string): readonly ModuleDefinition[];
};

/**
 * Thrown when the module declarations contradict each other. This is a
 * programming error found at startup, so it is thrown rather than
 * returned: the process must not boot with an inconsistent registry.
 */
export class InvalidModuleRegistryError extends Error {
  override readonly name = 'InvalidModuleRegistryError' as const;
}

const MODULE_KEY_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** Whether `input` is a well-formed module key: lower-case kebab-case. */
export function isModuleKey(input: string): boolean {
  return MODULE_KEY_PATTERN.test(input);
}

/**
 * Builds the registry, or throws `InvalidModuleRegistryError` when:
 *   - a key is not lower-case kebab-case;
 *   - two modules share a key;
 *   - a module depends on itself or on a module that is not registered;
 *   - an always-on module depends on a switchable one (it could then be
 *     running without something it needs);
 *   - the dependencies form a cycle.
 */
export function createModuleRegistry(definitions: readonly ModuleDefinition[]): ModuleRegistry {
  const byKey = new Map<string, ModuleDefinition>();
  for (const definition of definitions) {
    if (!isModuleKey(definition.key)) {
      throw new InvalidModuleRegistryError(
        `Invalid module key "${definition.key}": expected lower-case kebab-case`,
      );
    }
    if (byKey.has(definition.key)) {
      throw new InvalidModuleRegistryError(`Module "${definition.key}" is registered twice`);
    }
    byKey.set(definition.key, definition);
  }

  for (const definition of definitions) {
    for (const dependencyKey of definition.dependsOn) {
      if (dependencyKey === definition.key) {
        throw new InvalidModuleRegistryError(`Module "${definition.key}" depends on itself`);
      }
      const dependency = byKey.get(dependencyKey);
      if (dependency === undefined) {
        throw new InvalidModuleRegistryError(
          `Module "${definition.key}" depends on "${dependencyKey}", which is not registered`,
        );
      }
      if (definition.alwaysOn && !dependency.alwaysOn) {
        throw new InvalidModuleRegistryError(
          `Always-on module "${definition.key}" depends on switchable module "${dependencyKey}"`,
        );
      }
    }
  }

  // Repeatedly place every module whose dependencies are all placed.
  // Scanning in registration order keeps the result stable.
  const ordered: ModuleDefinition[] = [];
  const placed = new Set<string>();
  while (ordered.length < definitions.length) {
    const before = ordered.length;
    for (const definition of definitions) {
      if (placed.has(definition.key)) continue;
      if (definition.dependsOn.every((key) => placed.has(key))) {
        ordered.push(definition);
        placed.add(definition.key);
      }
    }
    if (ordered.length === before) {
      const stuck = definitions.filter((d) => !placed.has(d.key)).map((d) => d.key);
      throw new InvalidModuleRegistryError(
        `Circular dependency between modules: ${stuck.join(', ')}`,
      );
    }
  }

  return {
    ordered,
    get: (key) => byKey.get(key),
    dependentsOf: (key) => ordered.filter((definition) => definition.dependsOn.includes(key)),
  };
}
