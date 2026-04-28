import type { LegalEntity } from '../../src/domain/legal-entity.js';
import type { TenantTx } from '../../src/index.js';
import {
  type LegalEntityInsertData,
  insertLegalEntityWithGeneratedBasePartyId,
} from '../../src/infrastructure/repositories/legal-entity-repository.js';
import { insertParty } from '../../src/infrastructure/repositories/party-repository.js';

/**
 * Test-only convenience that performs the LegalEntity + self-Party
 * atomic bootstrap inside a single transaction. The `createLegalEntity`
 * service in Session 1.5 wraps the same logic with error translation
 * and `withTenantTx`; tests call this helper directly for repository
 * exercises without going through the full service path.
 *
 * Tests that exercise `createLegalEntity` itself should NOT use this —
 * they should call the service.
 */
export async function bootstrapTestLegalEntity(
  tx: TenantTx,
  input: LegalEntityInsertData,
): Promise<LegalEntity> {
  const legalEntity = await insertLegalEntityWithGeneratedBasePartyId(tx, input);
  await insertParty(tx, {
    id: legalEntity.basePartyId,
    tenantId: input.tenantId,
    legalEntityId: legalEntity.id,
    type: 'self',
    legalName: input.name,
    displayName: input.name,
    relationships: {
      is_customer: false,
      is_supplier: false,
      is_employee: false,
      is_tax_authority: false,
      is_bank: false,
      is_self: true,
    },
  });
  return legalEntity;
}
