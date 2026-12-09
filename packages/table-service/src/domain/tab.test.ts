import {
  type ArticleId,
  money,
  unsafeArticleId,
  unsafeBusinessUnitId,
  unsafeDiningTableId,
  unsafeStaffMemberId,
  unsafeTabId,
  unsafeTabLineId,
} from '@bi/core';
import { describe, expect, it } from 'vitest';
import {
  type ArticleToday,
  type Tab,
  type TabLine,
  allocateRemoval,
  buildTabView,
  parseTabStatus,
  whatIsLeft,
  whatIsOnTab,
} from './tab.js';

const ESPRESSO = unsafeArticleId('00000000-0000-0000-0000-0000000000a1');
const BEER = unsafeArticleId('00000000-0000-0000-0000-0000000000a2');
const WHISKY = unsafeArticleId('00000000-0000-0000-0000-0000000000a3');
const TAB = unsafeTabId('00000000-0000-0000-0000-0000000000b1');
const ANA = {
  staffMemberId: unsafeStaffMemberId('00000000-0000-0000-0000-0000000000c1'),
  name: 'Ana',
};
const lineId = (n: number) =>
  unsafeTabLineId(`00000000-0000-0000-0000-00000000d${String(n).padStart(3, '0')}`);

/** Order line `n` of `quantity` pieces; or, with `removes`, a removal from line `removes`. */
function line(n: number, articleId: ArticleId, quantity: number, removes?: number): TabLine {
  return {
    id: lineId(n),
    tabId: TAB,
    lineNumber: n,
    articleId,
    quantity,
    removesLineId: removes === undefined ? null : lineId(removes),
    removalReason: removes === undefined ? null : 'Pogrešan artikl',
    addedAt: new Date('2026-12-09T18:00:00Z'),
    addedBy: ANA,
    clientRequestId: '00000000-0000-0000-0000-0000000000e1',
    requestPosition: n,
  };
}

describe('what is left of the lines of a tab', () => {
  it('is the order less the removals that name it', () => {
    const lines = [
      line(1, ESPRESSO, 3),
      line(2, BEER, 2),
      line(3, ESPRESSO, -1, 1),
      line(4, ESPRESSO, -1, 1),
    ];
    expect(whatIsLeft(lines).map(({ line: l, left }) => [l.lineNumber, left])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it('keeps a line that was taken off whole, with nothing left', () => {
    const lines = [line(1, BEER, 2), line(2, BEER, -2, 1)];
    expect(whatIsLeft(lines).map(({ left }) => left)).toEqual([0]);
  });
});

describe('what is on a tab', () => {
  it('adds up an article ordered in several rounds, in the order articles first appeared', () => {
    const lines = [line(1, BEER, 2), line(2, ESPRESSO, 1), line(3, BEER, 3)];
    expect(whatIsOnTab(lines)).toEqual([
      { articleId: BEER, quantity: 5 },
      { articleId: ESPRESSO, quantity: 1 },
    ]);
  });

  it('leaves out an article of which nothing is left', () => {
    const lines = [line(1, BEER, 2), line(2, ESPRESSO, 1), line(3, ESPRESSO, -1, 2)];
    expect(whatIsOnTab(lines)).toEqual([{ articleId: BEER, quantity: 2 }]);
  });

  it('is empty for a tab from which everything was taken off', () => {
    expect(whatIsOnTab([line(1, BEER, 1), line(2, BEER, -1, 1)])).toEqual([]);
    expect(whatIsOnTab([])).toEqual([]);
  });
});

describe('taking pieces off a tab', () => {
  it('takes from the newest line of the article first', () => {
    const lines = [line(1, BEER, 2), line(2, ESPRESSO, 1), line(3, BEER, 3)];
    expect(allocateRemoval(lines, BEER, 1)).toEqual([{ lineId: lineId(3), quantity: 1 }]);
  });

  it('goes on to an older line when the newest is not enough', () => {
    const lines = [line(1, BEER, 2), line(2, BEER, 3)];
    expect(allocateRemoval(lines, BEER, 4)).toEqual([
      { lineId: lineId(2), quantity: 3 },
      { lineId: lineId(1), quantity: 1 },
    ]);
  });

  it('counts what was already taken off', () => {
    const lines = [line(1, BEER, 2), line(2, BEER, 3), line(3, BEER, -3, 2)];
    expect(allocateRemoval(lines, BEER, 2)).toEqual([{ lineId: lineId(1), quantity: 2 }]);
  });

  it('refuses more than is on the tab, and an article that is not on it', () => {
    const lines = [line(1, BEER, 2)];
    expect(allocateRemoval(lines, BEER, 3)).toBeNull();
    expect(allocateRemoval(lines, ESPRESSO, 1)).toBeNull();
    expect(allocateRemoval([], BEER, 1)).toBeNull();
  });

  it('takes everything when asked for exactly what is there', () => {
    const lines = [line(1, BEER, 2), line(2, BEER, 1)];
    expect(allocateRemoval(lines, BEER, 3)).toEqual([
      { lineId: lineId(2), quantity: 1 },
      { lineId: lineId(1), quantity: 2 },
    ]);
  });
});

describe('a tab as it is shown', () => {
  const tab: Tab = {
    id: TAB,
    tenantId: '00000000-0000-0000-0000-0000000000f1',
    businessUnitId: unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000f2'),
    diningTableId: unsafeDiningTableId('00000000-0000-0000-0000-0000000000f3'),
    status: 'open',
    version: 2,
    openedAt: new Date('2026-12-09T18:00:00Z'),
    openedBy: ANA,
    closedAt: null,
    closedBy: null,
    receiptId: null,
    paymentClientRequestId: null,
    createdAt: new Date('2026-12-09T18:00:00Z'),
    updatedAt: new Date('2026-12-09T18:05:00Z'),
  };
  const today = (list: ArticleToday[]) => new Map(list.map((a) => [a.id, a]));

  it('prices what is on it at today’s prices and adds it up', () => {
    const lines = [line(1, ESPRESSO, 2), line(2, BEER, 3), line(3, BEER, -1, 2)];
    const view = buildTabView(
      tab,
      lines,
      today([
        { id: ESPRESSO, name: 'Espresso', price: money(180n, 'EUR'), isActive: true },
        { id: BEER, name: 'Pivo', price: money(350n, 'EUR'), isActive: false },
      ]),
    );
    expect(view.items).toEqual([
      {
        articleId: ESPRESSO,
        articleName: 'Espresso',
        quantity: 2,
        unitPrice: money(180n, 'EUR'),
        lineTotal: money(360n, 'EUR'),
        onSale: true,
      },
      {
        articleId: BEER,
        articleName: 'Pivo',
        quantity: 2,
        unitPrice: money(350n, 'EUR'),
        lineTotal: money(700n, 'EUR'),
        onSale: false,
      },
    ]);
    expect(view.pieces).toBe(4);
    expect(view.totals).toEqual([money(1060n, 'EUR')]);
  });

  it('gives one total per currency', () => {
    const view = buildTabView(
      tab,
      [line(1, ESPRESSO, 1), line(2, WHISKY, 2), line(3, BEER, 1)],
      today([
        { id: ESPRESSO, name: 'Espresso', price: money(180n, 'EUR'), isActive: true },
        { id: WHISKY, name: 'Whisky', price: money(900n, 'USD'), isActive: true },
        { id: BEER, name: 'Pivo', price: money(350n, 'EUR'), isActive: true },
      ]),
    );
    expect(view.totals).toEqual([money(530n, 'EUR'), money(1800n, 'USD')]);
  });

  it('has no items and no totals when nothing is on it', () => {
    const view = buildTabView(tab, [], today([]));
    expect(view).toEqual({ tab, items: [], pieces: 0, totals: [] });
  });

  it('throws when an article of a line is not among the articles given', () => {
    expect(() => buildTabView(tab, [line(1, ESPRESSO, 1)], today([]))).toThrow(/is missing/);
  });
});

describe('parseTabStatus', () => {
  it('accepts the three statuses and throws on anything else', () => {
    expect(parseTabStatus('open')).toBe('open');
    expect(parseTabStatus('paid')).toBe('paid');
    expect(parseTabStatus('emptied')).toBe('emptied');
    expect(() => parseTabStatus('closed')).toThrow(/unknown tab status/);
  });
});
