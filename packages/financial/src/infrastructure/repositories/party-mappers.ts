import { isErr, parseCurrency } from '@bi/core';
import type { Address, AddressKind } from '../../domain/address.js';
import type { BankAccountInfo } from '../../domain/bank-account-info.js';
import type { Contact } from '../../domain/contact.js';
import type { PartyTaxId } from '../../domain/party-tax-id.js';
import type { PartyRelationships, PartyType } from '../db/tables/parties.js';
import type {
  PartyTaxIdKind,
  PartyTaxIdPartyType,
  partyTaxIds,
} from '../db/tables/party-tax-ids.js';

/**
 * Structural parsers for Party-side jsonb shapes and closed-enum text
 * columns. Each parser is the row → domain mapper's tail-attach: it
 * validates structure and discriminator membership, then returns a value
 * carrying the typed brand. Failure throws — by ADR 0014, jsonb shape
 * violations on the read path are programmer errors (the DB CHECK
 * constraints should have caught them), not user-facing errors. The
 * thrown Error propagates to Fastify's default handler as 500.
 *
 * The `as <Brand>` casts at each parser's tail are sanctioned by the
 * same rule that admits `parseOib`'s cast: structural validation has
 * already proven the value belongs to the closed set, so the cast is
 * a brand-attach rather than a type assertion. They live exclusively
 * inside this module — no caller of these parsers re-casts.
 */

const ADDRESS_KINDS: readonly AddressKind[] = ['billing', 'shipping', 'registered'];
const PARTY_TYPES: readonly PartyType[] = ['company', 'individual', 'government', 'self'];
const PARTY_TAX_ID_KINDS: readonly PartyTaxIdKind[] = ['oib', 'vat', 'other'];
const PARTY_TAX_ID_PARTY_TYPES: readonly PartyTaxIdPartyType[] = [
  'company',
  'individual',
  'government',
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(obj: Record<string, unknown>, field: string, parent: string): string {
  const v = obj[field];
  if (typeof v !== 'string') {
    throw new Error(`${parent}.${field}: expected string, got ${JSON.stringify(v)}`);
  }
  return v;
}

function requireBoolean(obj: Record<string, unknown>, field: string, parent: string): boolean {
  const v = obj[field];
  if (typeof v !== 'boolean') {
    throw new Error(`${parent}.${field}: expected boolean, got ${JSON.stringify(v)}`);
  }
  return v;
}

function nullableString(
  obj: Record<string, unknown>,
  field: string,
  parent: string,
): string | null {
  const v = obj[field];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') {
    throw new Error(`${parent}.${field}: expected string|null, got ${JSON.stringify(v)}`);
  }
  return v;
}

export function parseAddressKind(raw: unknown): AddressKind {
  if (typeof raw !== 'string' || !ADDRESS_KINDS.includes(raw as AddressKind)) {
    throw new Error(
      `Address.kind: expected one of ${ADDRESS_KINDS.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as AddressKind;
}

export function parsePartyType(raw: unknown): PartyType {
  if (typeof raw !== 'string' || !PARTY_TYPES.includes(raw as PartyType)) {
    throw new Error(
      `Party.type: expected one of ${PARTY_TYPES.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as PartyType;
}

export function parsePartyTaxIdKind(raw: unknown): PartyTaxIdKind {
  if (typeof raw !== 'string' || !PARTY_TAX_ID_KINDS.includes(raw as PartyTaxIdKind)) {
    throw new Error(
      `PartyTaxId.kind: expected one of ${PARTY_TAX_ID_KINDS.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as PartyTaxIdKind;
}

export function parsePartyTaxIdPartyType(raw: unknown): PartyTaxIdPartyType {
  if (typeof raw !== 'string' || !PARTY_TAX_ID_PARTY_TYPES.includes(raw as PartyTaxIdPartyType)) {
    throw new Error(
      `PartyTaxId.party_type: expected one of ${PARTY_TAX_ID_PARTY_TYPES.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as PartyTaxIdPartyType;
}

export function parseAddress(raw: unknown): Address {
  if (!isPlainObject(raw)) {
    throw new Error(`Address: not a plain object, got ${JSON.stringify(raw)}`);
  }
  return {
    kind: parseAddressKind(raw.kind),
    street: requireString(raw, 'street', 'Address'),
    city: requireString(raw, 'city', 'Address'),
    postalCode: requireString(raw, 'postalCode', 'Address'),
    country: requireString(raw, 'country', 'Address'),
  };
}

export function parseAddresses(raw: unknown): readonly Address[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Party.addresses: not an array, got ${JSON.stringify(raw)}`);
  }
  return raw.map(parseAddress);
}

export function parseContact(raw: unknown): Contact {
  if (!isPlainObject(raw)) {
    throw new Error(`Contact: not a plain object, got ${JSON.stringify(raw)}`);
  }
  return {
    name: requireString(raw, 'name', 'Contact'),
    email: nullableString(raw, 'email', 'Contact'),
    phone: nullableString(raw, 'phone', 'Contact'),
    role: nullableString(raw, 'role', 'Contact'),
  };
}

export function parseContacts(raw: unknown): readonly Contact[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Party.contacts: not an array, got ${JSON.stringify(raw)}`);
  }
  return raw.map(parseContact);
}

export function parseBankAccountInfo(raw: unknown): BankAccountInfo {
  if (!isPlainObject(raw)) {
    throw new Error(`BankAccountInfo: not a plain object, got ${JSON.stringify(raw)}`);
  }
  const currencyRaw = raw.currency;
  if (typeof currencyRaw !== 'string') {
    throw new Error(
      `BankAccountInfo.currency: expected string, got ${JSON.stringify(currencyRaw)}`,
    );
  }
  const currencyResult = parseCurrency(currencyRaw);
  if (isErr(currencyResult)) {
    throw new Error(
      `BankAccountInfo.currency: parseCurrency failed (kind=${currencyResult.error.kind}, input=${JSON.stringify(currencyRaw)})`,
    );
  }
  return {
    iban: requireString(raw, 'iban', 'BankAccountInfo'),
    swift: nullableString(raw, 'swift', 'BankAccountInfo'),
    bankName: requireString(raw, 'bankName', 'BankAccountInfo'),
    currency: currencyResult.value,
    isPrimary: requireBoolean(raw, 'isPrimary', 'BankAccountInfo'),
  };
}

export function parseBankAccounts(raw: unknown): readonly BankAccountInfo[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Party.bank_accounts: not an array, got ${JSON.stringify(raw)}`);
  }
  return raw.map(parseBankAccountInfo);
}

export function parseRelationships(raw: unknown): PartyRelationships {
  if (!isPlainObject(raw)) {
    throw new Error(`Party.relationships: not a plain object, got ${JSON.stringify(raw)}`);
  }
  return {
    is_customer: requireBoolean(raw, 'is_customer', 'PartyRelationships'),
    is_supplier: requireBoolean(raw, 'is_supplier', 'PartyRelationships'),
    is_employee: requireBoolean(raw, 'is_employee', 'PartyRelationships'),
    is_tax_authority: requireBoolean(raw, 'is_tax_authority', 'PartyRelationships'),
    is_bank: requireBoolean(raw, 'is_bank', 'PartyRelationships'),
    is_self: requireBoolean(raw, 'is_self', 'PartyRelationships'),
  };
}

export function parseMetadata(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error(`Party.metadata: not a plain object, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

export type PartyTaxIdRow = typeof partyTaxIds.$inferSelect;

export function rowToPartyTaxId(row: PartyTaxIdRow): PartyTaxId {
  return {
    id: row.id,
    partyId: row.partyId,
    legalEntityId: row.legalEntityId,
    kind: parsePartyTaxIdKind(row.kind),
    value: row.value,
    country: row.country,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Group an array by a derived key. Used by `hydratePartiesWithTaxIds` to
 * fan a single bulk `party_tax_ids` query out into per-party arrays
 * without an N+1 query pattern.
 */
export function groupBy<K, T>(items: readonly T[], keyOf: (t: T) => K): Map<K, T[]> {
  const result = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = result.get(key);
    if (existing) {
      existing.push(item);
    } else {
      result.set(key, [item]);
    }
  }
  return result;
}
