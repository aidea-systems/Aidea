import { describe, expect, it } from 'vitest';
import {
  InvalidModuleRegistryError,
  type ModuleDefinition,
  createModuleRegistry,
  isModuleKey,
} from './module-registry.js';

const financial: ModuleDefinition = { key: 'financial', alwaysOn: true, dependsOn: [] };
const org: ModuleDefinition = { key: 'org', alwaysOn: true, dependsOn: ['financial'] };
const catalog: ModuleDefinition = { key: 'catalog', alwaysOn: false, dependsOn: ['org'] };
const till: ModuleDefinition = {
  key: 'till',
  alwaysOn: false,
  dependsOn: ['catalog', 'financial', 'org'],
};
const tableService: ModuleDefinition = {
  key: 'table-service',
  alwaysOn: false,
  dependsOn: ['till'],
};

const keys = (definitions: readonly ModuleDefinition[]) => definitions.map((d) => d.key);

describe('isModuleKey', () => {
  it.each(['org', 'financial', 'table-service', 'till2', 'a-b-c'])('accepts %j', (key) => {
    expect(isModuleKey(key)).toBe(true);
  });

  it.each(['', 'Org', 'table_service', '-org', 'org-', 'org--x', '1org', 'org x'])(
    'rejects %j',
    (key) => {
      expect(isModuleKey(key)).toBe(false);
    },
  );
});

describe('createModuleRegistry — ordering', () => {
  it('keeps registration order when it already respects dependencies', () => {
    const registry = createModuleRegistry([financial, org, catalog, till, tableService]);
    expect(keys(registry.ordered)).toEqual([
      'financial',
      'org',
      'catalog',
      'till',
      'table-service',
    ]);
  });

  it('puts every module after the modules it depends on, whatever the input order', () => {
    const registry = createModuleRegistry([tableService, till, catalog, org, financial]);
    expect(keys(registry.ordered)).toEqual([
      'financial',
      'org',
      'catalog',
      'till',
      'table-service',
    ]);
  });

  it('keeps registration order between modules that do not constrain each other', () => {
    const inventory: ModuleDefinition = { key: 'inventory', alwaysOn: false, dependsOn: ['org'] };
    expect(keys(createModuleRegistry([financial, org, inventory, catalog]).ordered)).toEqual([
      'financial',
      'org',
      'inventory',
      'catalog',
    ]);
    expect(keys(createModuleRegistry([financial, org, catalog, inventory]).ordered)).toEqual([
      'financial',
      'org',
      'catalog',
      'inventory',
    ]);
  });

  it('accepts an empty list', () => {
    expect(createModuleRegistry([]).ordered).toEqual([]);
  });
});

describe('createModuleRegistry — lookups', () => {
  const registry = createModuleRegistry([financial, org, catalog, till, tableService]);

  it('finds a module by key', () => {
    expect(registry.get('till')).toBe(till);
    expect(registry.get('missing')).toBeUndefined();
  });

  it('lists direct dependents only, in registry order', () => {
    expect(keys(registry.dependentsOf('org'))).toEqual(['catalog', 'till']);
    expect(keys(registry.dependentsOf('till'))).toEqual(['table-service']);
    expect(keys(registry.dependentsOf('table-service'))).toEqual([]);
  });
});

describe('createModuleRegistry — rejects inconsistent declarations', () => {
  it('rejects a malformed key', () => {
    const bad: ModuleDefinition = { key: 'Table_Service', alwaysOn: false, dependsOn: [] };
    expect(() => createModuleRegistry([bad])).toThrow(InvalidModuleRegistryError);
    expect(() => createModuleRegistry([bad])).toThrow(/Invalid module key/);
  });

  it('rejects a key registered twice', () => {
    expect(() => createModuleRegistry([financial, org, org])).toThrow(/registered twice/);
  });

  it('rejects a dependency that is not registered', () => {
    expect(() => createModuleRegistry([financial, catalog])).toThrow(
      /"catalog" depends on "org", which is not registered/,
    );
  });

  it('rejects a module that depends on itself', () => {
    const selfish: ModuleDefinition = { key: 'till', alwaysOn: false, dependsOn: ['till'] };
    expect(() => createModuleRegistry([selfish])).toThrow(/depends on itself/);
  });

  it('rejects an always-on module that depends on a switchable one', () => {
    const needy: ModuleDefinition = { key: 'audit', alwaysOn: true, dependsOn: ['catalog'] };
    expect(() => createModuleRegistry([financial, org, catalog, needy])).toThrow(
      /Always-on module "audit" depends on switchable module "catalog"/,
    );
  });

  it('rejects a cycle and names the modules in it', () => {
    const a: ModuleDefinition = { key: 'a', alwaysOn: false, dependsOn: ['c'] };
    const b: ModuleDefinition = { key: 'b', alwaysOn: false, dependsOn: ['a'] };
    const c: ModuleDefinition = { key: 'c', alwaysOn: false, dependsOn: ['b'] };
    expect(() => createModuleRegistry([financial, a, b, c])).toThrow(
      /Circular dependency between modules: a, b, c/,
    );
  });
});
