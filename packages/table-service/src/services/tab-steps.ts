import {
  type ArticleId,
  type BusinessUnitId,
  type DiningTableId,
  type Result,
  err,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import {
  type ArticleToday,
  type Tab,
  type TabActor,
  type TabLine,
  type TabView,
  buildTabView,
} from '../domain/tab.js';
import {
  isTabRequestRaceViolation,
  listTabLines,
} from '../infrastructure/repositories/tab-repository.js';
import type { TableServiceDeps } from './table-service-deps.js';

/**
 * The steps that putting something on a tab, taking something off and
 * paying have in common (docs/modules/table-service.md).
 */

export type StaffSessionError = { kind: 'StaffSessionNotValid' };

/**
 * Who is at the table: the holder of a valid staff session at this
 * venue. `StaffSessionNotValid` covers every way of not being logged in
 * alike; `org` does not say which. No OIB is asked for here: a tab goes
 * to nobody. The till asks for one when the table pays.
 */
export async function requireLoggedIn(
  tx: TenantTx,
  deps: Pick<TableServiceDeps, 'clock' | 'staffSessions'>,
  businessUnitId: BusinessUnitId,
  staffSessionToken: string,
): Promise<Result<TabActor, StaffSessionError>> {
  const holder = await deps.staffSessions.resolveStaffSession(tx, {
    businessUnitId,
    token: staffSessionToken,
    now: deps.clock(),
  });
  if (holder === null) {
    return err({ kind: 'StaffSessionNotValid' });
  }
  return ok({ staffMemberId: holder.staffMemberId, name: holder.name });
}

export type DiningTableNotFoundError = { kind: 'DiningTableNotFound'; id: DiningTableId };

/**
 * A change to a tab as the services hand it back: the tab with what is
 * on it now. `repeated` is true when the request had already been
 * written; nothing was done by this call.
 */
export type TabChange = TabView & { readonly repeated: boolean };

/** Today's name and price of every article the lines name. */
export async function articlesOfLines(
  tx: TenantTx,
  deps: Pick<TableServiceDeps, 'articles'>,
  businessUnitId: BusinessUnitId,
  lines: readonly TabLine[],
): Promise<Map<ArticleId, ArticleToday>> {
  const ids = [...new Set(lines.map((line) => line.articleId))];
  if (ids.length === 0) return new Map();
  const found = await deps.articles.findArticles(tx, businessUnitId, ids);
  return new Map(found.map((article) => [article.id, article]));
}

/** A tab with what is on it, at today's prices. */
export async function viewOfTab(
  tx: TenantTx,
  deps: Pick<TableServiceDeps, 'articles'>,
  tab: Tab,
): Promise<TabView> {
  const lines = await listTabLines(tx, tab.id);
  const articles = await articlesOfLines(tx, deps, tab.businessUnitId, lines);
  return buildTabView(tab, lines, articles);
}

/**
 * Run the transactional part of a request, and once more if it met the
 * unique index that stops a racing copy of the same request. The first
 * transaction was rolled back whole and the other copy's lines are
 * committed; the second run's repeat check finds them.
 */
export async function withRequestRaceRetry<T>(
  db: Database,
  inTx: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  try {
    return await withTenantTx(db, inTx);
  } catch (e: unknown) {
    if (!isTabRequestRaceViolation(e)) throw e;
    return withTenantTx(db, inTx);
  }
}
