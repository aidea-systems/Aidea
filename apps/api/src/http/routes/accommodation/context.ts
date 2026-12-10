import type {
  AccommodationDeps,
  ChangeReservationRoomError,
  ChangeReservationStatusError,
  CreateRatePlanError,
  CreateReservationError,
  CreateRoomError,
  CreateRoomTypeError,
  RatePlanLifecycleError,
  RoomLifecycleError,
  RoomTypeLifecycleError,
  UpdateRatePlanError,
  UpdateRoomError,
  UpdateRoomTypeError,
} from '@bi/accommodation';
import type { Database } from '@bi/db';
import type { FastifyReply, preHandlerAsyncHookHandler } from 'fastify';

/**
 * What the accommodation route files share. Kept in its own file, with
 * no imports from the other route files, so that `accommodation.ts` can
 * import them and they can import this without a cycle: `BASE` paths
 * are computed when a route file loads, and a cycle would read this
 * constant before it exists.
 */
export const ACCOMMODATION_BASE_PATH = '/v1/business-units/:unitId/accommodation';

/** Handed to each route file by the plugin in `accommodation.ts`. */
export type AccommodationRouteContext = {
  userDb: Database;
  deps: AccommodationDeps;
  /** The `preHandler` every accommodation route carries. */
  guard: preHandlerAsyncHookHandler;
};

/** Every error an accommodation service can return. */
export type AccommodationError =
  | CreateRoomTypeError
  | UpdateRoomTypeError
  | RoomTypeLifecycleError
  | CreateRoomError
  | UpdateRoomError
  | RoomLifecycleError
  | CreateRatePlanError
  | UpdateRatePlanError
  | RatePlanLifecycleError
  | CreateReservationError
  | ChangeReservationStatusError
  | ChangeReservationRoomError;

/**
 * The status each error answers with, and for "not found" its
 * snake-case code. Keyed by every kind, so a new error does not compile
 * until it has a line here.
 *
 *   400 - the request itself is wrong (the schema catches most of it
 *         before a service runs; these are for completeness)
 *   404 - nothing by that id in this business unit
 *   409 - the request is well formed and cannot be done as things stand
 */
const ANSWERS: Record<AccommodationError['kind'], { status: number; error?: string }> = {
  // The guard has already answered 404 for a unit that does not exist,
  // so this means it vanished in between.
  BusinessUnitNotFound: { status: 404, error: 'business_unit_not_found' },
  BusinessUnitInactive: { status: 409 },

  RoomTypeNotFound: { status: 404, error: 'room_type_not_found' },
  RoomNotFound: { status: 404, error: 'room_not_found' },
  RatePlanNotFound: { status: 404, error: 'rate_plan_not_found' },
  ReservationNotFound: { status: 404, error: 'reservation_not_found' },

  NegativeRate: { status: 400 },
  InvalidAdjustment: { status: 400 },
  InvalidDates: { status: 400 },
  InvalidGuests: { status: 400 },

  RoomTypeNameAlreadyExists: { status: 409 },
  CannotUpdateInactiveRoomType: { status: 409 },
  RoomTypeHasActiveRooms: { status: 409 },
  RoomTypeInactive: { status: 409 },
  RoomNumberAlreadyExists: { status: 409 },
  CannotUpdateInactiveRoom: { status: 409 },
  RoomIsHeld: { status: 409 },
  RatePlanNameAlreadyExists: { status: 409 },
  CannotUpdateInactiveRatePlan: { status: 409 },
  RatePlanInactive: { status: 409 },
  ArrivalInThePast: { status: 409 },
  TooManyGuests: { status: 409 },
  RoomNotOfType: { status: 409 },
  RoomInactive: { status: 409 },
  RoomNotFree: { status: 409 },
  NoRoomFree: { status: 409 },
  StatusChangeNotAllowed: { status: 409 },
  TooEarlyForNoShow: { status: 409 },
  ReservationHoldsNoRoom: { status: 409 },
};

/**
 * Answer a service's error: its kind as `error` (or the snake-case code
 * of a "not found"), with its fields beside it. A date among them goes
 * out as `YYYY-MM-DD`: every date an accommodation error carries is a
 * calendar date.
 */
export function replyWithAccommodationError(
  reply: FastifyReply,
  e: AccommodationError,
): FastifyReply {
  const answer = ANSWERS[e.kind];
  const fields = Object.fromEntries(
    Object.entries(e).map(([key, value]) => [
      key,
      value instanceof Date ? value.toISOString().slice(0, 10) : value,
    ]),
  );
  return reply.code(answer.status).send({ error: answer.error ?? e.kind, ...fields });
}

/** A path id that is malformed: 400, naming the entity. */
export function replyWithBadId(
  reply: FastifyReply,
  entity: string,
  path: { kind: 'invalid_path_param' } | { kind: 'invalid_id'; details: unknown },
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: `invalid_${entity}_id`, details: path.details });
}
