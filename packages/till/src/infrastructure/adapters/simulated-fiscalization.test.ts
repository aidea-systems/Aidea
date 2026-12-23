import {
  type BasisPoints,
  isOk,
  money,
  parseBasisPoints,
  parseBusinessPremisesCode,
  parseCashRegisterCode,
  parseOib,
  unsafeReceiptId,
} from '@bi/core';
import { describe, expect, it } from 'vitest';
import type { FiscalizationRequest } from '../../domain/fiscalization.js';
import type { ReceiptTax } from '../../domain/receipt.js';
import { createSimulatedFiscalization } from './simulated-fiscalization.js';

function unwrap<T>(r: { kind: 'ok'; value: T } | { kind: 'err'; error: unknown }): T {
  if (!isOk(r)) throw new Error('bad fixture');
  return r.value;
}
const bp = (value: number): BasisPoints => unwrap(parseBasisPoints(value));

function tax(vat: number, consumptionTax = 0): ReceiptTax {
  return {
    vatRateBp: bp(vat),
    consumptionTaxRateBp: bp(consumptionTax),
    gross: money(1000n, 'EUR'),
    net: money(800n, 'EUR'),
    vat: money(200n, 'EUR'),
    consumptionTax: money(0n, 'EUR'),
  };
}

const NOW = new Date('2026-12-08T12:00:00.000Z');
const port = createSimulatedFiscalization({ clock: () => NOW });

function request(overrides: Partial<FiscalizationRequest> = {}): FiscalizationRequest {
  return {
    receiptId: unsafeReceiptId('00000000-0000-0000-0000-0000000000a1'),
    taxpayerOib: unwrap(parseOib('18683136487')),
    operatorOib: unwrap(parseOib('34567890125')),
    issuedAt: new Date('2026-12-08T11:59:30.000Z'),
    number: 42,
    premisesCode: unwrap(parseBusinessPremisesCode('POSL1')),
    registerCode: unwrap(parseCashRegisterCode('1')),
    paymentMethod: 'cash',
    recipientOib: null,
    total: money(1000n, 'EUR'),
    taxes: [tax(2500, 300), tax(1300)],
    passThrough: money(0n, 'EUR'),
    lateDelivery: false,
    ...overrides,
  };
}

describe('the fiscalization simulator', () => {
  it('says it is a simulator', () => {
    expect(port.mode).toBe('simulated');
  });

  it('accepts an ordinary receipt and gives it identifiers in the real formats', async () => {
    const outcome = await port.fiscalize(request());
    expect(outcome.kind).toBe('accepted');
    if (outcome.kind !== 'accepted') return;
    expect(outcome.zki).toMatch(/^[0-9a-f]{32}$/);
    expect(outcome.jir).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('gives the same receipt the same ZKI and a different receipt a different one', async () => {
    const first = await port.fiscalize(request());
    const again = await port.fiscalize(request());
    const other = await port.fiscalize(request({ number: 43 }));
    expect(first.zki).toBe(again.zki);
    expect(other.zki).not.toBe(first.zki);
    // The JIR is the authority's, new with every acceptance.
    if (first.kind === 'accepted' && again.kind === 'accepted') {
      expect(again.jir).not.toBe(first.jir);
    }
  });

  it('accepts each VAT rate in force and consumption tax up to 3 %', async () => {
    for (const vat of [0, 500, 1300, 2500]) {
      expect((await port.fiscalize(request({ taxes: [tax(vat, 300)] }))).kind).toBe('accepted');
    }
  });

  it('refuses a VAT rate that is not in force', async () => {
    const outcome = await port.fiscalize(request({ taxes: [tax(2500), tax(1000)] }));
    expect(outcome).toMatchObject({ kind: 'rejected', code: 'vat_rate_not_allowed' });
    // A refusal still carries the ZKI: the receipt was handed out with it.
    expect(outcome.zki).toMatch(/^[0-9a-f]{32}$/);
  });

  it('refuses consumption tax above 3 %', async () => {
    const outcome = await port.fiscalize(request({ taxes: [tax(2500, 301)] }));
    expect(outcome).toMatchObject({ kind: 'rejected', code: 'consumption_tax_rate_too_high' });
  });

  it('refuses a receipt dated in the future', async () => {
    const outcome = await port.fiscalize(
      request({ issuedAt: new Date('2026-12-08T12:00:00.001Z') }),
    );
    expect(outcome).toMatchObject({ kind: 'rejected', code: 'issued_in_the_future' });
    expect((await port.fiscalize(request({ issuedAt: NOW }))).kind).toBe('accepted');
  });

  it('refuses a receipt more than 30 days old, and takes one of exactly 30 days', async () => {
    const thirtyDays = new Date('2026-11-08T12:00:00.000Z');
    expect((await port.fiscalize(request({ issuedAt: thirtyDays }))).kind).toBe('accepted');
    const older = new Date('2026-11-08T11:59:59.999Z');
    expect(await port.fiscalize(request({ issuedAt: older }))).toMatchObject({
      kind: 'rejected',
      code: 'issued_too_long_ago',
    });
  });
});
