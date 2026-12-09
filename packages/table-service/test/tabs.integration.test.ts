import { randomUUID } from 'node:crypto';
import {
  type ArticleId,
  type DiningTableId,
  type TabId,
  isOk,
  money,
  unsafeTabId,
  unsafeTillRegisterId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type FiscalizationPort,
  closeTillShift,
  computeTillShiftTotals,
  findReceiptById,
  findTillShiftById,
  issueReceipt,
  listReceipts,
} from '@bi/till';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type TabChange,
  addToTab,
  deactivateDiningTable,
  findOpenTabOfTable,
  findTabById,
  listTabLines,
  payTab,
  readFloor,
  readTableTab,
  removeFromTab,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { cleanupTableServiceTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  asA,
  logIn,
  must,
  staffMember,
  tableServiceDeps,
  takeOffSale,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * Tabs: putting something on a table, taking it off, and paying
 * (docs/modules/table-service.md; ADR 0023). Against a real database,
 * with the real till, catalog, org and ledger behind it.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let v: Venue;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupTableServiceTestData(superuserDb);
  clock = testClock('2026-12-09T18:00:00Z');
  v = await venue(userDb, clock);
});

afterAll(async () => {
  await cleanupTableServiceTestData(superuserDb);
});

const deps = () => tableServiceDeps(clock);
const read = <T>(fn: (tx: Parameters<Parameters<typeof withTenantTx>[1]>[0]) => Promise<T>) =>
  asA(() => withTenantTx(userDb, fn));

type Round = readonly (readonly [ArticleId, number])[];

function add(table: DiningTableId, round: Round, clientRequestId = randomUUID(), token = v.token) {
  return asA(() =>
    addToTab(userDb, deps(), {
      businessUnitId: v.cafe,
      staffSessionToken: token,
      diningTableId: table,
      clientRequestId,
      lines: round.map(([articleId, quantity]) => ({ articleId, quantity })),
    }),
  );
}

function remove(
  table: DiningTableId,
  articleId: ArticleId,
  quantity: number,
  reason = 'Pogrešan artikl',
  clientRequestId = randomUUID(),
) {
  return asA(() =>
    removeFromTab(userDb, deps(), {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      diningTableId: table,
      clientRequestId,
      articleId,
      quantity,
      reason,
    }),
  );
}

function pay(
  tab: { id: TabId; version: number },
  options: {
    paymentMethod?: 'cash' | 'card';
    clientRequestId?: string;
    token?: string;
    fiscalization?: FiscalizationPort;
    tillRegisterId?: Venue['tillRegisterId'];
  } = {},
) {
  return asA(() =>
    payTab(userDb, tableServiceDeps(clock, options.fiscalization), {
      businessUnitId: v.cafe,
      staffSessionToken: options.token ?? v.token,
      tabId: tab.id,
      version: tab.version,
      tillRegisterId: options.tillRegisterId ?? v.tillRegisterId,
      paymentMethod: options.paymentMethod ?? 'cash',
      clientRequestId: options.clientRequestId ?? randomUUID(),
    }),
  );
}

/** The tab a successful change left behind, as `{ id, version }` for paying. */
function tabOf(change: { kind: 'ok'; value: TabChange } | { kind: 'err'; error: unknown }) {
  if (change.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(change.error)}`);
  return change.value.tab;
}

const receiptsOfCafe = () => read((tx) => listReceipts(tx, v.cafe, {}, null, 50));
const openTab = (table: DiningTableId) => read((tx) => findOpenTabOfTable(tx, table));

describe('putting something on a table', () => {
  it('opens a tab with the first round and puts the next round on the same tab', async () => {
    const first = await add(v.table1, [
      [v.espresso, 2],
      [v.beer, 1],
    ]);
    expect(isOk(first)).toBe(true);
    if (!isOk(first)) return;

    expect(first.value.repeated).toBe(false);
    expect(first.value.tab.status).toBe('open');
    expect(first.value.tab.version).toBe(1);
    expect(first.value.tab.diningTableId).toBe(v.table1);
    expect(first.value.tab.openedBy).toEqual({ staffMemberId: v.waiter, name: 'Ana' });
    expect(first.value.tab.openedAt).toEqual(clock.now);
    expect(first.value.pieces).toBe(3);
    expect(first.value.totals).toEqual([money(710n, 'EUR')]);

    clock.now = new Date('2026-12-09T18:20:00Z');
    const second = await add(v.table1, [
      [v.sandwich, 1],
      [v.espresso, 1],
    ]);
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;

    expect(second.value.tab.id).toBe(first.value.tab.id);
    expect(second.value.tab.version).toBe(2);
    // Per article, in the order the articles first appeared.
    expect(second.value.items.map((item) => [item.articleName, item.quantity])).toEqual([
      ['Espresso', 3],
      ['Pivo', 1],
      ['Sendvič', 1],
    ]);
    expect(second.value.items[0]).toMatchObject({
      unitPrice: money(180n, 'EUR'),
      lineTotal: money(540n, 'EUR'),
      onSale: true,
    });
    expect(second.value.totals).toEqual([money(1310n, 'EUR')]);

    // What is stored: what was ordered, by whom and when. No amounts.
    const lines = await read((tx) => listTabLines(tx, first.value.tab.id));
    expect(
      lines.map((l) => [l.lineNumber, l.articleId, l.quantity, l.requestPosition, l.addedBy.name]),
    ).toEqual([
      [1, v.espresso, 2, 1, 'Ana'],
      [2, v.beer, 1, 2, 'Ana'],
      [3, v.sandwich, 1, 1, 'Ana'],
      [4, v.espresso, 1, 2, 'Ana'],
    ]);
    expect(lines[2]?.addedAt).toEqual(new Date('2026-12-09T18:20:00Z'));

    // Another table is not touched.
    expect(await openTab(v.table2)).toBeNull();
  });

  it('writes a repeated request once', async () => {
    const id = randomUUID();
    const first = await add(v.table1, [[v.beer, 2]], id);
    const again = await add(v.table1, [[v.beer, 2]], id.toUpperCase());

    expect(isOk(again) && again.value.repeated).toBe(true);
    expect(tabOf(again).id).toBe(tabOf(first).id);
    expect(tabOf(again).version).toBe(1);
    expect(isOk(again) && again.value.pieces).toBe(2);
    expect(await read((tx) => listTabLines(tx, tabOf(first).id))).toHaveLength(1);
  });

  it('refuses what cannot be served, and opens no tab for it', async () => {
    expect(await add(v.table1, [[v.beer, 1]], randomUUID(), 'not-a-token')).toEqual({
      kind: 'err',
      error: { kind: 'StaffSessionNotValid' },
    });
    expect(await add(UNKNOWN_ID as DiningTableId, [[v.beer, 1]])).toMatchObject({
      error: { kind: 'DiningTableNotFound' },
    });
    expect(await add(v.table1, [])).toMatchObject({ error: { kind: 'NoLines' } });
    expect(
      await add(v.table1, [
        [v.beer, 1],
        [v.espresso, 0],
      ]),
    ).toMatchObject({ error: { kind: 'InvalidQuantity', lineNumber: 2 } });
    expect(await add(v.table1, [[v.beer, 1000]])).toMatchObject({
      error: { kind: 'InvalidQuantity', lineNumber: 1 },
    });
    expect(await add(v.table1, [[UNKNOWN_ID as ArticleId, 1]])).toMatchObject({
      error: { kind: 'ArticleNotFound', lineNumber: 1 },
    });

    await takeOffSale(userDb, asA, v.cafe, v.sandwich);
    expect(await add(v.table1, [[v.sandwich, 1]])).toMatchObject({
      error: { kind: 'ArticleNotOnSale', lineNumber: 1, articleId: v.sandwich },
    });

    must(
      'deactivate table',
      await asA(() => deactivateDiningTable(userDb, deps(), v.cafe, v.table2)),
    );
    expect(await add(v.table2, [[v.beer, 1]])).toMatchObject({
      error: { kind: 'DiningTableInactive', id: v.table2 },
    });

    expect(await openTab(v.table1)).toBeNull();
    expect(await openTab(v.table2)).toBeNull();
  });

  it('gives a free table one tab when two tablets add to it at once', async () => {
    const [a, b] = await Promise.all([
      add(v.tableT1, [[v.beer, 2]]),
      add(v.tableT1, [[v.espresso, 1]]),
    ]);

    expect(tabOf(a).id).toBe(tabOf(b).id);
    const tab = await openTab(v.tableT1);
    expect(tab?.version).toBe(2);
    const lines = await read((tx) => listTabLines(tx, tabOf(a).id));
    expect(lines.map((l) => l.lineNumber)).toEqual([1, 2]);
    expect(lines.map((l) => l.quantity).sort()).toEqual([1, 2]);
  });
});

describe('taking something off a table', () => {
  it('takes from the newest line first and keeps every line, with who and why', async () => {
    const first = await add(v.table1, [
      [v.beer, 2],
      [v.espresso, 1],
    ]);
    await add(v.table1, [[v.beer, 3]]);

    clock.now = new Date('2026-12-09T18:30:00Z');
    const removed = await remove(v.table1, v.beer, 4, 'Gost se predomislio');
    expect(isOk(removed)).toBe(true);
    if (!isOk(removed)) return;

    expect(removed.value.tab.status).toBe('open');
    expect(removed.value.tab.version).toBe(3);
    expect(removed.value.items.map((item) => [item.articleName, item.quantity])).toEqual([
      ['Pivo', 1],
      ['Espresso', 1],
    ]);
    expect(removed.value.totals).toEqual([money(530n, 'EUR')]);

    const lines = await read((tx) => listTabLines(tx, tabOf(first).id));
    // The three orders stand as they were written.
    expect(lines.slice(0, 3).map((l) => [l.articleId, l.quantity, l.removesLineId])).toEqual([
      [v.beer, 2, null],
      [v.espresso, 1, null],
      [v.beer, 3, null],
    ]);
    // Two removals: the newer order whole, then one piece of the older.
    expect(lines.slice(3).map((l) => [l.quantity, l.removesLineId, l.removalReason])).toEqual([
      [-3, lines[2]?.id, 'Gost se predomislio'],
      [-1, lines[0]?.id, 'Gost se predomislio'],
    ]);
    expect(lines[3]?.addedBy).toEqual({ staffMemberId: v.waiter, name: 'Ana' });
    expect(lines[3]?.addedAt).toEqual(new Date('2026-12-09T18:30:00Z'));
  });

  it('refuses what is not there, needs a reason, and writes a repeated request once', async () => {
    expect(await remove(v.table1, v.beer, 1)).toEqual({
      kind: 'err',
      error: { kind: 'NoOpenTab', diningTableId: v.table1 },
    });

    const opened = await add(v.table1, [[v.beer, 2]]);
    expect(await remove(v.table1, v.beer, 3)).toEqual({
      kind: 'err',
      error: { kind: 'NotOnTab', articleId: v.beer, onTab: 2 },
    });
    expect(await remove(v.table1, v.espresso, 1)).toEqual({
      kind: 'err',
      error: { kind: 'NotOnTab', articleId: v.espresso, onTab: 0 },
    });
    expect(await remove(v.table1, v.beer, 0)).toMatchObject({ error: { kind: 'InvalidQuantity' } });
    expect(await remove(v.table1, v.beer, 1, '')).toMatchObject({
      error: { kind: 'InvalidRemovalReason' },
    });
    expect(await remove(v.table1, v.beer, 1, 'x'.repeat(201))).toMatchObject({
      error: { kind: 'InvalidRemovalReason' },
    });
    expect((await openTab(v.table1))?.version).toBe(1);

    const id = randomUUID();
    const once = await remove(v.table1, v.beer, 1, 'Pogrešna količina', id);
    const again = await remove(v.table1, v.beer, 1, 'Pogrešna količina', id);
    expect(isOk(once) && once.value.pieces).toBe(1);
    expect(isOk(again) && again.value.repeated).toBe(true);
    expect(isOk(again) && again.value.pieces).toBe(1);
    expect(await read((tx) => listTabLines(tx, tabOf(opened).id))).toHaveLength(2);
  });

  it('closes a tab from which everything was taken off, and frees the table', async () => {
    const opened = await add(v.table1, [[v.espresso, 1]]);
    clock.now = new Date('2026-12-09T18:05:00Z');
    const emptied = await remove(v.table1, v.espresso, 1, 'Pogrešan stol');

    expect(tabOf(emptied).status).toBe('emptied');
    expect(tabOf(emptied).closedAt).toEqual(new Date('2026-12-09T18:05:00Z'));
    expect(tabOf(emptied).closedBy).toEqual({ staffMemberId: v.waiter, name: 'Ana' });
    expect(tabOf(emptied).receiptId).toBeNull();
    expect(isOk(emptied) && emptied.value.items).toEqual([]);
    expect(await openTab(v.table1)).toBeNull();

    // It stays on record with its lines, and cannot be paid.
    expect(await read((tx) => listTabLines(tx, tabOf(opened).id))).toHaveLength(2);
    expect(await pay(tabOf(emptied))).toEqual({
      kind: 'err',
      error: { kind: 'TabNotOpen', id: tabOf(opened).id, status: 'emptied' },
    });

    // What the table orders next goes on a new tab.
    const next = await add(v.table1, [[v.beer, 1]]);
    expect(tabOf(next).id).not.toBe(tabOf(opened).id);
    expect(tabOf(next).version).toBe(1);
  });
});

describe('what the database itself refuses', () => {
  /** Run one statement as the application role and say how it failed. */
  async function refusal(statement: ReturnType<typeof sql>) {
    try {
      await asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
      return null;
    } catch (e: unknown) {
      const r = e as { code?: string; constraint_name?: string };
      return { code: r.code, constraint: r.constraint_name };
    }
  }

  it('lets nobody rewrite a tab line, delete one, or move a tab', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 2]]));

    expect(
      await refusal(sql`update app.tab_lines set quantity = 1 where tab_id = ${tab.id}`),
    ).toMatchObject({ code: '42501' });
    expect(await refusal(sql`delete from app.tab_lines where tab_id = ${tab.id}`)).toMatchObject({
      code: '42501',
    });
    expect(await refusal(sql`delete from app.tabs where id = ${tab.id}`)).toMatchObject({
      code: '42501',
    });
    expect(
      await refusal(sql`update app.tabs set dining_table_id = ${v.table2} where id = ${tab.id}`),
    ).toMatchObject({ code: '42501' });
    expect(
      await refusal(sql`update app.tabs set opened_by_name = 'Netko drugi' where id = ${tab.id}`),
    ).toMatchObject({ code: '42501' });

    expect(await read((tx) => listTabLines(tx, tab.id))).toHaveLength(1);
  });

  it('takes no more off a line than is left of it, and nothing off a removal', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 2]]));
    await remove(v.table1, v.beer, 1);
    const [order, removal] = await read((tx) => listTabLines(tx, tab.id));
    if (!order || !removal) throw new Error('fixture: two lines expected');

    const line = (quantity: number, removes: string, lineNumber: number) => sql`
      insert into app.tab_lines (
        tenant_id, business_unit_id, tab_id, line_number, article_id, quantity,
        removes_line_id, removal_reason, added_at, added_by_staff_member_id, added_by_name,
        client_request_id, request_position
      ) values (
        ${tab.tenantId}, ${v.cafe}, ${tab.id}, ${lineNumber}, ${v.beer}, ${quantity},
        ${removes}, 'Pokušaj', now(), ${v.waiter}, 'Ana', ${randomUUID()}, 1
      )`;

    // One piece is left of the order; two cannot be taken.
    expect(await refusal(line(-2, order.id, 3))).toEqual({
      code: '23000',
      constraint: 'tab_lines_consistency_check',
    });
    // A removal is not something to take from.
    expect(await refusal(line(-1, removal.id, 3))).toEqual({
      code: '23000',
      constraint: 'tab_lines_consistency_check',
    });
    // The one that is left can be.
    expect(await refusal(line(-1, order.id, 3))).toBeNull();
  });

  it('writes nothing onto a closed tab and changes nothing of one', async () => {
    const paid = await pay(tabOf(await add(v.table1, [[v.beer, 1]])));
    if (!isOk(paid)) throw new Error('fixture: payment failed');
    const tab = paid.value.tab;

    expect(
      await refusal(sql`
        insert into app.tab_lines (
          tenant_id, business_unit_id, tab_id, line_number, article_id, quantity,
          added_at, added_by_staff_member_id, added_by_name, client_request_id, request_position
        ) values (
          ${tab.tenantId}, ${v.cafe}, ${tab.id}, 2, ${v.beer}, 1,
          now(), ${v.waiter}, 'Ana', ${randomUUID()}, 1
        )`),
    ).toEqual({ code: '23000', constraint: 'tab_lines_consistency_check' });

    expect(await refusal(sql`update app.tabs set version = 9 where id = ${tab.id}`)).toEqual({
      code: '23000',
      constraint: 'tabs_closed_immutable',
    });
    expect(
      await refusal(
        sql`update app.tabs set receipt_id = null, status = 'open' where id = ${tab.id}`,
      ),
    ).toMatchObject({ code: '23000' });
  });

  it('holds a paid tab to a receipt and an open one to none', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 1]]));
    expect(
      await refusal(sql`
        update app.tabs
        set status = 'paid', closed_at = now(), closed_by_staff_member_id = ${v.waiter},
            closed_by_name = 'Ana'
        where id = ${tab.id}`),
    ).toEqual({ code: '23514', constraint: 'tabs_paid_consistency_check' });
    expect(await refusal(sql`update app.tabs set status = 'emptied' where id = ${tab.id}`)).toEqual(
      { code: '23514', constraint: 'tabs_closed_consistency_check' },
    );
  });
});

describe('a table pays', () => {
  it('issues one receipt for what is on the tab, and closes the tab with it', async () => {
    await add(v.table1, [
      [v.beer, 2],
      [v.espresso, 1],
    ]);
    await add(v.table1, [
      [v.sandwich, 1],
      [v.beer, 1],
    ]);
    const tab = tabOf(await remove(v.table1, v.espresso, 1, 'Gost se predomislio'));

    clock.now = new Date('2026-12-09T19:10:00Z');
    const paid = await pay(tab, { paymentMethod: 'card' });
    expect(isOk(paid)).toBe(true);
    if (!isOk(paid)) return;

    expect(paid.value.repeated).toBe(false);
    expect(paid.value.fiscalizationFault).toBeNull();
    expect(paid.value.tab.status).toBe('paid');
    expect(paid.value.tab.receiptId).toBe(paid.value.receiptId);
    expect(paid.value.tab.closedAt).toEqual(new Date('2026-12-09T19:10:00Z'));
    expect(paid.value.tab.closedBy).toEqual({ staffMemberId: v.waiter, name: 'Ana' });

    // The receipt is an ordinary receipt of the till.
    const details = await read((tx) => findReceiptById(tx, v.cafe, paid.value.receiptId));
    if (details === null) throw new Error('the receipt of a paid tab exists');
    expect(details.receipt.kind).toBe('sale');
    expect(details.receipt.number).toBe(1);
    expect(details.receipt.paymentMethod).toBe('card');
    expect(details.receipt.operatorName).toBe('Ana');
    expect(details.receipt.issuedAt).toEqual(new Date('2026-12-09T19:10:00Z'));
    expect(details.receipt.fiscalStatus).toBe('fiscalized');
    expect(details.receipt.transactionId).not.toBeNull();
    // One line per article, in the order the articles first appeared;
    // the espresso that was taken off is not charged.
    expect(details.lines.map((l) => [l.articleName, l.quantity, l.lineTotal.amount])).toEqual([
      ['Pivo', 3, 1050n],
      ['Sendvič', 1, 420n],
    ]);
    expect(details.receipt.total).toEqual(money(1470n, 'EUR'));

    // It is in the shift like any sale.
    const totals = await read(async (tx) => {
      const shift = await findTillShiftById(tx, v.cafe, v.shiftId);
      if (shift === null) throw new Error('fixture: shift');
      return computeTillShiftTotals(tx, shift);
    });
    expect(totals.saleCount).toBe(1);
    expect(totals.total).toEqual(money(1470n, 'EUR'));

    // The table is free; what it orders next is a new tab.
    expect(await openTab(v.table1)).toBeNull();
    expect(tabOf(await add(v.table1, [[v.espresso, 1]])).id).not.toBe(tab.id);
  });

  it('answers a repeated payment with the same receipt', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 1]]));
    const id = randomUUID();
    const first = await pay(tab, { clientRequestId: id });
    const again = await pay(tab, { clientRequestId: id.toUpperCase() });

    expect(isOk(first) && isOk(again) && again.value.receiptId === first.value.receiptId).toBe(
      true,
    );
    expect(isOk(again) && again.value.repeated).toBe(true);
    expect((await receiptsOfCafe()).receipts).toHaveLength(1);

    // Another request for the same tab is told it is paid.
    expect(await pay(tab)).toEqual({
      kind: 'err',
      error: { kind: 'TabNotOpen', id: tab.id, status: 'paid' },
    });
  });

  it('refuses to charge a tab that changed since it was read, and uses no number for it', async () => {
    const seen = tabOf(await add(v.table1, [[v.beer, 1]]));
    // A colleague adds a round before the waiter takes the payment.
    await add(v.table1, [[v.espresso, 2]]);

    expect(await pay(seen)).toEqual({
      kind: 'err',
      error: { kind: 'TabChanged', id: seen.id, version: 2 },
    });
    expect((await receiptsOfCafe()).receipts).toHaveLength(0);
    expect((await openTab(v.table1))?.version).toBe(2);

    const paid = await pay({ id: seen.id, version: 2 });
    if (!isOk(paid)) throw new Error('payment with the current version failed');
    const details = await read((tx) => findReceiptById(tx, v.cafe, paid.value.receiptId));
    expect(details?.receipt.number).toBe(1);
    expect(details?.receipt.total).toEqual(money(710n, 'EUR'));
  });

  it('passes on the till’s refusal and leaves the tab open', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 1]]));

    // Someone without an OIB can serve the table but not issue a receipt.
    const helper = await staffMember(userDb, asA, 'Iva', null, [v.cafe]);
    const helperToken = await logIn(userDb, asA, clock, v.cafe, helper);
    const more = tabOf(await add(v.table1, [[v.espresso, 1]], randomUUID(), helperToken));
    expect(more.version).toBe(2);
    expect(await pay(more, { token: helperToken })).toMatchObject({
      error: { kind: 'ReceiptRefused', error: { kind: 'StaffMemberHasNoOib' } },
    });

    expect(await pay(more, { tillRegisterId: unsafeTillRegisterId(UNKNOWN_ID) })).toMatchObject({
      error: { kind: 'ReceiptRefused', error: { kind: 'TillRegisterNotFound' } },
    });
    expect(await pay(more, { token: 'not-a-token' })).toEqual({
      kind: 'err',
      error: { kind: 'StaffSessionNotValid' },
    });
    expect(await pay({ id: unsafeTabId(UNKNOWN_ID), version: 1 })).toMatchObject({
      error: { kind: 'TabNotFound' },
    });

    // No sale without an open shift, at a table as over the counter.
    must(
      'close shift',
      await asA(() =>
        closeTillShift(userDb, tillDeps(clock), {
          businessUnitId: v.cafe,
          staffSessionToken: v.token,
          shiftId: v.shiftId,
          countedCash: 5000n,
        }),
      ),
    );
    expect(await pay(more)).toMatchObject({
      error: { kind: 'ReceiptRefused', error: { kind: 'NoOpenShift' } },
    });

    expect((await receiptsOfCafe()).receipts).toHaveLength(0);
    const still = await read((tx) => findTabById(tx, v.cafe, tab.id));
    expect(still?.status).toBe('open');
    expect(still?.version).toBe(2);
    // Serving goes on without a shift; only the money waits for one.
    expect(tabOf(await add(v.table1, [[v.beer, 1]])).version).toBe(3);
  });

  it('charges what was ordered even if it was taken off sale since', async () => {
    const tab = tabOf(
      await add(v.table1, [
        [v.sandwich, 2],
        [v.beer, 1],
      ]),
    );
    await takeOffSale(userDb, asA, v.cafe, v.sandwich);

    // The tab says so, and it cannot be ordered again.
    const view = await read((tx) => readTableTab(tx, deps(), v.cafe, v.table1));
    expect(isOk(view) && view.value?.items.map((item) => [item.articleName, item.onSale])).toEqual([
      ['Sendvič', false],
      ['Pivo', true],
    ]);
    expect(await add(v.table1, [[v.sandwich, 1]])).toMatchObject({
      error: { kind: 'ArticleNotOnSale' },
    });

    const paid = await pay(tab);
    if (!isOk(paid)) throw new Error(`payment failed: ${JSON.stringify(paid.error)}`);
    const details = await read((tx) => findReceiptById(tx, v.cafe, paid.value.receiptId));
    expect(details?.lines.map((l) => [l.articleName, l.quantity])).toEqual([
      ['Sendvič', 2],
      ['Pivo', 1],
    ]);
    expect(details?.receipt.total).toEqual(money(1190n, 'EUR'));
  });

  it('does not close a tab against the receipt of another sale', async () => {
    const id = randomUUID();
    const sale = await asA(() =>
      issueReceipt(userDb, tillDeps(clock), {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        tillRegisterId: v.tillRegisterId,
        paymentMethod: 'cash',
        clientRequestId: id,
        lines: [{ articleId: v.espresso, quantity: 1 }],
      }),
    );
    expect(isOk(sale)).toBe(true);

    const tab = tabOf(await add(v.table1, [[v.beer, 4]]));
    expect(await pay(tab, { clientRequestId: id })).toEqual({
      kind: 'err',
      error: { kind: 'ClientRequestIdAlreadyUsed' },
    });
    expect((await openTab(v.table1))?.id).toBe(tab.id);
    expect((await receiptsOfCafe()).receipts).toHaveLength(1);
  });

  it('is paid once when two tablets take the payment at once', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 2]]));
    const outcomes = await Promise.all([pay(tab), pay(tab, { paymentMethod: 'card' })]);

    expect(outcomes.filter((o) => isOk(o))).toHaveLength(1);
    expect(outcomes.find((o) => !isOk(o))).toEqual({
      kind: 'err',
      error: { kind: 'TabNotOpen', id: tab.id, status: 'paid' },
    });
    expect((await receiptsOfCafe()).receipts).toHaveLength(1);
  });

  it('loses nothing when a round and a payment meet', async () => {
    const tab = tabOf(await add(v.table1, [[v.beer, 2]]));
    const [round, payment] = await Promise.all([add(v.table1, [[v.espresso, 1]]), pay(tab)]);
    expect(isOk(round)).toBe(true);

    const receipts = (await receiptsOfCafe()).receipts;
    const open = await openTab(v.table1);
    if (isOk(payment)) {
      // The payment came first: it charged what the waiter saw, and the
      // round opened a new tab.
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.total).toEqual(money(700n, 'EUR'));
      expect(open?.id).not.toBe(tab.id);
      expect(open?.version).toBe(1);
    } else {
      // The round came first: the payment was told the tab changed.
      expect(payment.error).toEqual({ kind: 'TabChanged', id: tab.id, version: 2 });
      expect(receipts).toHaveLength(0);
      expect(open?.id).toBe(tab.id);
    }
    const onTable = await read((tx) => readTableTab(tx, deps(), v.cafe, v.table1));
    expect(isOk(onTable) && onTable.value?.items.some((i) => i.articleName === 'Espresso')).toBe(
      true,
    );
  });

  it('stands when fiscalization fails', async () => {
    const down: FiscalizationPort = {
      mode: 'simulated',
      fiscalize: async () => {
        throw new Error('the tax authority is not answering');
      },
    };
    const tab = tabOf(await add(v.table1, [[v.beer, 1]]));
    const paid = await pay(tab, { fiscalization: down });

    if (!isOk(paid)) throw new Error('a payment is not undone by fiscalization');
    expect(paid.value.tab.status).toBe('paid');
    const details = await read((tx) => findReceiptById(tx, v.cafe, paid.value.receiptId));
    expect(details?.receipt.fiscalStatus).toBe('pending');
    expect(details?.receipt.fiscalAttempts).toBe(1);
  });
});

describe('the floor', () => {
  it('shows every area with its tables, and each open table with what is on it', async () => {
    await add(v.table2, [
      [v.espresso, 2],
      [v.beer, 1],
    ]);
    const floor = await read((tx) => readFloor(tx, deps(), v.cafe));

    expect(floor.areas.map((a) => [a.area.name, a.tables.map((t) => t.table.label)])).toEqual([
      ['Terasa', ['T1']],
      ['Unutra', ['1', '2']],
    ]);
    const inside = floor.areas[1]?.tables ?? [];
    expect(inside[0]?.openTab).toBeNull();
    expect(inside[1]?.openTab).toMatchObject({
      pieces: 3,
      totals: [money(710n, 'EUR')],
      tab: { status: 'open', version: 1, openedBy: { name: 'Ana' } },
    });
    expect(floor.areas[0]?.tables[0]?.table.seats).toBe(6);
  });

  it('reads one table: its open tab, nothing when it is free, not found when it is not here', async () => {
    await add(v.table1, [[v.sandwich, 1]]);

    const open = await read((tx) => readTableTab(tx, deps(), v.cafe, v.table1));
    expect(isOk(open) && open.value?.totals).toEqual([money(420n, 'EUR')]);
    expect(await read((tx) => readTableTab(tx, deps(), v.cafe, v.table2))).toEqual({
      kind: 'ok',
      value: null,
    });
    expect(
      await read((tx) => readTableTab(tx, deps(), v.cafe, UNKNOWN_ID as DiningTableId)),
    ).toMatchObject({ error: { kind: 'DiningTableNotFound' } });
  });
});
