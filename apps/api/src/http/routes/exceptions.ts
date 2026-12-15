import { type AccommodationDeps, readAccommodationFindings } from '@bi/accommodation';
import { type BusinessUnitId, type ModuleRegistry, isOk } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { checkModuleAccess } from '@bi/org';
import { type TillDeps, readTillFindings } from '@bi/till';
import type { FastifyPluginAsync } from 'fastify';
import { mayAtUnit } from '../../access.js';
import { callerAccess } from '../lib/access-guard.js';
import {
  type GroupException,
  type VenueFindings,
  buildExceptions,
} from '../lib/build-exceptions.js';
import { listAllBusinessUnits } from '../lib/list-all-business-units.js';
import { bigintToSafeNumber } from '../serialize/bigint.js';

/**
 * The group's exceptions (docs/architecture.md, "Exceptions"):
 *
 *   GET /v1/exceptions
 *
 * Like the overview this route belongs to no module. It asks each
 * module that has findings for those of every active venue the caller
 * reaches with `exceptions.read`, and only where that module is
 * switched on for the venue; `buildExceptions` puts them in one list,
 * most severe first, then the oldest. Nothing is stored: dealing with
 * the record makes the finding go away.
 *
 * The answer is `{ exceptions: [...] }`, each with `id`, `kind`,
 * `severity` (`critical`, `warning`, `info`), `businessUnitId`, `at`
 * (when it began) and the facts of its kind. **No guest's name is in
 * it.** The words are the screen's.
 */
export interface ExceptionsRoutesOptions {
  userDb: Database;
  modules: ModuleRegistry;
  till: Pick<TillDeps, 'clock' | 'businessUnits' | 'cashRegisters'>;
  accommodation: AccommodationDeps;
}

export const exceptionsRoutes: FastifyPluginAsync<ExceptionsRoutesOptions> = async (app, opts) => {
  app.get('/v1/exceptions', async (request, reply) => {
    const access = callerAccess(request);
    const exceptions = await withTenantTx(opts.userDb, async (tx) => {
      const isOn = async (id: BusinessUnitId, key: string) =>
        isOk(await checkModuleAccess(tx, { modules: opts.modules }, id, key));
      const venues: VenueFindings[] = [];
      for (const unit of await listAllBusinessUnits(tx, null)) {
        if (!unit.isActive || !mayAtUnit(access, 'exceptions.read', unit)) continue;
        venues.push({
          businessUnitId: unit.id,
          till: (await isOn(unit.id, 'till'))
            ? await readTillFindings(tx, opts.till, unit.id)
            : null,
          accommodation: (await isOn(unit.id, 'accommodation'))
            ? await readAccommodationFindings(tx, opts.accommodation, unit.id)
            : null,
        });
      }
      return buildExceptions(venues);
    });
    return reply.code(200).send({ exceptions: exceptions.map(serializeException) });
  });
};

const calendar = (date: Date) => date.toISOString().slice(0, 10);

function serializeException(e: GroupException): Record<string, unknown> {
  const base = {
    id: e.id,
    kind: e.kind,
    severity: e.severity,
    businessUnitId: e.businessUnitId,
    at: e.at.toISOString(),
  };
  switch (e.kind) {
    case 'receipts-not-fiscalized':
      return { ...base, receipts: e.receipts };
    case 'guests-not-registered':
      return { ...base, stays: e.stays, refusedReports: e.refusedReports };
    case 'stays-left-unpaid':
      return { ...base, stays: e.stays };
    case 'arrivals-overdue':
      return { ...base, reservations: e.reservations, at: calendar(e.at) };
    case 'shift-left-open':
      return {
        ...base,
        shiftId: e.shiftId,
        register: e.register,
        businessDate: calendar(e.businessDate),
      };
    case 'cash-difference':
      return {
        ...base,
        shiftId: e.shiftId,
        register: e.register,
        difference: {
          amount: bigintToSafeNumber(e.difference.amount, 'difference'),
          currency: e.difference.currency,
        },
      };
    case 'room-out-of-order':
      return { ...base, roomId: e.roomId, roomNumber: e.roomNumber, reason: e.reason };
  }
}
