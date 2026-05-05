import type { AccountId, LegalEntityId, PartyId, PartyTaxIdId } from '@bi/core';
import type { InferSelectModel } from 'drizzle-orm';
import { describe, expectTypeOf, it } from 'vitest';
import type { accounts } from './tables/accounts.js';
import type { legalEntities } from './tables/legal-entities.js';
import type { parties } from './tables/parties.js';
import type { partyTaxIds } from './tables/party-tax-ids.js';

describe('legalEntities — branded ID column types', () => {
  it('select model uses LegalEntityId for id', () => {
    type Row = InferSelectModel<typeof legalEntities>;
    expectTypeOf<Row['id']>().toEqualTypeOf<LegalEntityId>();
  });

  it('select model uses PartyId for basePartyId', () => {
    type Row = InferSelectModel<typeof legalEntities>;
    expectTypeOf<Row['basePartyId']>().toEqualTypeOf<PartyId>();
  });

  it('select model uses string for tenantId (TenantId brand deferred per backlog)', () => {
    type Row = InferSelectModel<typeof legalEntities>;
    expectTypeOf<Row['tenantId']>().toEqualTypeOf<string>();
  });
});

describe('parties — branded ID column types', () => {
  it('select model uses PartyId for id', () => {
    type Row = InferSelectModel<typeof parties>;
    expectTypeOf<Row['id']>().toEqualTypeOf<PartyId>();
  });

  it('select model uses LegalEntityId for legalEntityId', () => {
    type Row = InferSelectModel<typeof parties>;
    expectTypeOf<Row['legalEntityId']>().toEqualTypeOf<LegalEntityId>();
  });

  it('select model uses the closed PartyType union for type', () => {
    type Row = InferSelectModel<typeof parties>;
    expectTypeOf<Row['type']>().toEqualTypeOf<'company' | 'individual' | 'government' | 'self'>();
  });

  it('select model uses the structured relationships shape', () => {
    type Row = InferSelectModel<typeof parties>;
    expectTypeOf<Row['relationships']>().toEqualTypeOf<{
      is_customer: boolean;
      is_supplier: boolean;
      is_employee: boolean;
      is_tax_authority: boolean;
      is_bank: boolean;
      is_self: boolean;
    }>();
  });
});

describe('partyTaxIds — branded ID column types', () => {
  it('select model uses PartyTaxIdId for id', () => {
    type Row = InferSelectModel<typeof partyTaxIds>;
    expectTypeOf<Row['id']>().toEqualTypeOf<PartyTaxIdId>();
  });

  it('select model uses LegalEntityId for legalEntityId', () => {
    type Row = InferSelectModel<typeof partyTaxIds>;
    expectTypeOf<Row['legalEntityId']>().toEqualTypeOf<LegalEntityId>();
  });

  it('select model uses PartyId for partyId', () => {
    type Row = InferSelectModel<typeof partyTaxIds>;
    expectTypeOf<Row['partyId']>().toEqualTypeOf<PartyId>();
  });

  it('select model uses the closed PartyTaxIdKind union for kind', () => {
    type Row = InferSelectModel<typeof partyTaxIds>;
    expectTypeOf<Row['kind']>().toEqualTypeOf<'oib' | 'vat' | 'other'>();
  });

  it("select model excludes 'self' from partyType (companion CHECK in 0005)", () => {
    type Row = InferSelectModel<typeof partyTaxIds>;
    expectTypeOf<Row['partyType']>().toEqualTypeOf<'company' | 'individual' | 'government'>();
  });
});

describe('accounts — branded ID column types', () => {
  it('select model uses AccountId for id', () => {
    type Row = InferSelectModel<typeof accounts>;
    expectTypeOf<Row['id']>().toEqualTypeOf<AccountId>();
  });

  it('select model uses AccountId | null for parentId', () => {
    type Row = InferSelectModel<typeof accounts>;
    expectTypeOf<Row['parentId']>().toEqualTypeOf<AccountId | null>();
  });

  it('select model uses LegalEntityId for legalEntityId', () => {
    type Row = InferSelectModel<typeof accounts>;
    expectTypeOf<Row['legalEntityId']>().toEqualTypeOf<LegalEntityId>();
  });

  it('select model uses the closed AccountType union for accountType', () => {
    type Row = InferSelectModel<typeof accounts>;
    expectTypeOf<Row['accountType']>().toEqualTypeOf<
      'asset' | 'liability' | 'equity' | 'revenue' | 'expense'
    >();
  });

  it('select model uses the closed NormalBalance union for normalBalance', () => {
    type Row = InferSelectModel<typeof accounts>;
    expectTypeOf<Row['normalBalance']>().toEqualTypeOf<'debit' | 'credit'>();
  });

  it('select model uses string | null for currency (parsed downstream)', () => {
    type Row = InferSelectModel<typeof accounts>;
    expectTypeOf<Row['currency']>().toEqualTypeOf<string | null>();
  });
});

describe('AccountId brand distinction', () => {
  it('AccountId is not assignable to LegalEntityId or PartyId', () => {
    type AccountRow = InferSelectModel<typeof accounts>;
    function takesLegalEntityId(_: LegalEntityId): void {
      // No-op.
    }
    function takesPartyId(_: PartyId): void {
      // No-op.
    }
    function check(account: AccountRow): void {
      // @ts-expect-error - AccountId is not assignable to LegalEntityId
      takesLegalEntityId(account.id);
      // @ts-expect-error - AccountId is not assignable to PartyId
      takesPartyId(account.id);
    }
    void check;
  });
});

describe('LegalEntityId and PartyId brand distinction', () => {
  it('LegalEntityId is not assignable to PartyId', () => {
    type LeRow = InferSelectModel<typeof legalEntities>;
    function takesPartyId(_: PartyId): void {
      // No-op; type-level assertion only.
    }
    function check(le: LeRow): void {
      // @ts-expect-error - LegalEntityId is not assignable to PartyId
      takesPartyId(le.id);
    }
    void check;
  });

  it('PartyId is not assignable to LegalEntityId', () => {
    type PartyRow = InferSelectModel<typeof parties>;
    function takesLegalEntityId(_: LegalEntityId): void {
      // No-op.
    }
    function check(party: PartyRow): void {
      // @ts-expect-error - PartyId is not assignable to LegalEntityId
      takesLegalEntityId(party.id);
    }
    void check;
  });
});
