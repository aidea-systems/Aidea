import type {
  AccommodationDeps,
  AddStayChargeError,
  AssignHousekeepingTaskError,
  CancelStayInvoiceError,
  ChangeReservationDatesError,
  ChangeReservationRoomError,
  ChangeReservationStatusError,
  ChangeReservationTermsError,
  CheckInError,
  CheckOutError,
  CloseFoundItemError,
  CompleteHousekeepingTaskError,
  CreateMinibarItemError,
  CreateRatePlanError,
  CreateReservationError,
  CreateRoomError,
  CreateRoomTypeError,
  InspectHousekeepingTaskError,
  MinibarItemLifecycleError,
  MoveBillLinesError,
  PayStayBillError,
  RatePlanLifecycleError,
  ReadGuestBillError,
  RecordMinibarCheckError,
  RegisterFoundItemError,
  RemoveStayChargeError,
  RoomLifecycleError,
  RoomTypeLifecycleError,
  SetBillSettingsError,
  SetMinibarItemTaxClassError,
  SetRoomHousekeepingStatusError,
  SetRoomOutOfOrderError,
  StartHousekeepingTaskError,
  StayGuestNotFoundError,
  UpdateFoundItemError,
  UpdateMinibarItemError,
  UpdateRatePlanError,
  UpdateReservationError,
  UpdateRoomError,
  UpdateRoomTypeError,
  WriteStayGuestError,
} from '@bi/accommodation';
import type { StayGuestId } from '@bi/core';
import type { Database } from '@bi/db';
import type { FastifyReply, preHandlerAsyncHookHandler } from 'fastify';
import { bigintToSafeNumber } from '../../serialize/bigint.js';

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
  | ChangeReservationRoomError
  | ChangeReservationDatesError
  | ChangeReservationTermsError
  | UpdateReservationError
  | CheckInError
  | CheckOutError
  | SetRoomHousekeepingStatusError
  | SetRoomOutOfOrderError
  | ReadGuestBillError
  | AddStayChargeError
  | RemoveStayChargeError
  | MoveBillLinesError
  | SetBillSettingsError
  | PayStayBillError
  | CancelStayInvoiceError
  | AssignHousekeepingTaskError
  | StartHousekeepingTaskError
  | CompleteHousekeepingTaskError
  | InspectHousekeepingTaskError
  | RegisterFoundItemError
  | UpdateFoundItemError
  | CloseFoundItemError
  | CreateMinibarItemError
  | UpdateMinibarItemError
  | SetMinibarItemTaxClassError
  | MinibarItemLifecycleError
  | RecordMinibarCheckError
  | WriteStayGuestError
  | StayGuestNotFoundError
  | { kind: 'DocumentNumberErased'; id: StayGuestId }
  | { kind: 'GuestAlreadyReported'; id: StayGuestId };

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
  StayChargeNotFound: { status: 404, error: 'stay_charge_not_found' },
  StayInvoiceNotFound: { status: 404, error: 'stay_invoice_not_found' },
  HousekeepingTaskNotFound: { status: 404, error: 'housekeeping_task_not_found' },
  StayGuestNotFound: { status: 404, error: 'stay_guest_not_found' },
  MinibarItemNotFound: { status: 404, error: 'minibar_item_not_found' },
  FoundItemNotFound: { status: 404, error: 'found_item_not_found' },
  TaxClassNotFound: { status: 404, error: 'tax_class_not_found' },

  NegativeRate: { status: 400 },
  InvalidAdjustment: { status: 400 },
  InvalidDates: { status: 400 },
  InvalidGuests: { status: 400 },
  InvalidAmount: { status: 400 },
  InvalidTouristTax: { status: 400 },
  InvalidCancellationReason: { status: 400 },
  InvalidIssue: { status: 400 },
  InvalidGuest: { status: 400 },
  ClosingNoteRequired: { status: 400 },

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
  DepartureInThePast: { status: 409 },
  ArrivalFixedAfterCheckIn: { status: 409 },
  TermsFixedAfterCheckIn: { status: 409 },
  RateCurrencyDiffers: { status: 409 },
  ReservationNotChangeable: { status: 409 },
  StayRoomTaken: { status: 409 },
  FewerThanGuestsEntered: { status: 409 },
  TooManyGuests: { status: 409 },
  RoomNotOfType: { status: 409 },
  RoomInactive: { status: 409 },
  RoomNotFree: { status: 409 },
  NoRoomFree: { status: 409 },
  StatusChangeNotAllowed: { status: 409 },
  TooEarlyForNoShow: { status: 409 },
  ReservationHoldsNoRoom: { status: 409 },
  TooEarlyForCheckIn: { status: 409 },
  StayHasEnded: { status: 409 },
  RoomOutOfOrder: { status: 409 },
  RoomOccupied: { status: 409 },
  RoomNotReady: { status: 409 },
  RoomHoldsCannotMove: { status: 409 },
  BillNotSetUp: { status: 409 },
  ChargeNotAllowed: { status: 409 },
  DepartmentNotSetUp: { status: 409 },
  ClientRequestIdAlreadyUsed: { status: 409 },
  NotACharge: { status: 409 },
  ChargeAlreadyRemoved: { status: 409 },
  BillLinesNotMovable: { status: 409 },
  UnknownBillLine: { status: 409 },
  TaxClassInactive: { status: 409 },
  TouristTaxAccountNotUsable: { status: 409 },
  BillNotSettled: { status: 409 },
  BillAlreadyInvoiced: { status: 409 },
  BillNotPayable: { status: 409 },
  NothingToPay: { status: 409 },
  BillChanged: { status: 409 },
  MinibarItemNameAlreadyExists: { status: 409 },
  CannotUpdateInactiveMinibarItem: { status: 409 },
  MinibarItemNotOffered: { status: 409 },
  NoStayForMinibar: { status: 409 },
  TouristTaxAccountNotSet: { status: 409 },
  InvoiceAlreadyCancelled: { status: 409 },
  HousekeepingTaskNotOpen: { status: 409 },
  HousekeepingTaskNotFinished: { status: 409 },
  StaffMemberNotAtVenue: { status: 409 },
  FoundItemClosed: { status: 409 },
  GuestsNotAllowed: { status: 409 },
  StayIsFull: { status: 409 },
  GuestAlreadyOnStay: { status: 409 },
  DocumentNumberErased: { status: 409 },
  GuestAlreadyReported: { status: 409 },
  // The till's refusals are answered by the routes, as the till's own
  // routes answer them; these lines are for the table's completeness.
  ReceiptRefused: { status: 409 },
  CancellationRefused: { status: 409 },
};

/**
 * A value of an error as it goes out: every `Date` an accommodation
 * error carries is a calendar date, and an amount of money (what a stay
 * still owes) is a whole number of minor units.
 */
function onTheWire(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'bigint') return bigintToSafeNumber(value, 'amount');
  if (Array.isArray(value)) return value.map(onTheWire);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, onTheWire(inner)]));
  }
  return value;
}

/**
 * Answer a service's error: its kind as `error` (or the snake-case code
 * of a "not found"), with its fields beside it. A date among them goes
 * out as `YYYY-MM-DD`, also inside a list: every date an accommodation
 * error carries is a calendar date.
 */
export function replyWithAccommodationError(
  reply: FastifyReply,
  e: AccommodationError,
): FastifyReply {
  const answer = ANSWERS[e.kind];
  const fields = onTheWire(e) as Record<string, unknown>;
  return reply.code(answer.status).send({ ...fields, error: answer.error ?? e.kind });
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
