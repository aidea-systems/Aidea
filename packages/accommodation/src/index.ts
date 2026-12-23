/**
 * Implementation of the accommodation module: the rooms a venue lets
 * and the reservations that hold them. See
 * docs/modules/accommodation.md and ADR 0024.
 *
 * Other modules must not import from here. apps/api imports this package
 * at the composition root to register the module, run its migrations
 * and serve its routes.
 */

export { ACCOMMODATION_MODULE_KEY, accommodationModule } from './module.js';
export { accommodationMigrations } from './infrastructure/db/module-migrations.js';
export { roomTypes } from './infrastructure/db/tables/room-types.js';
export { rooms } from './infrastructure/db/tables/rooms.js';
export { roomRatePlans } from './infrastructure/db/tables/room-rate-plans.js';
export { roomReservations } from './infrastructure/db/tables/room-reservations.js';
export { accommodationBillSettings } from './infrastructure/db/tables/bill-settings.js';
export {
  stayBillLines,
  stayCharges,
  stayInvoices,
} from './infrastructure/db/tables/stay-charges.js';

// Domain types.
export {
  ROOM_TYPE_CAPACITY_MAX,
  ROOM_TYPE_NAME_MAX_LENGTH,
  type RoomType,
  type UpdatableRoomTypeFields,
} from './domain/room-type.js';
export {
  ROOM_FLOOR_MAX,
  ROOM_FLOOR_MIN,
  ROOM_HOUSEKEEPING_STATUSES,
  ROOM_NUMBER_MAX_LENGTH,
  ROOM_OUT_OF_ORDER_REASON_MAX_LENGTH,
  ROOM_STATUSES,
  type Room,
  type RoomHousekeepingStatus,
  type RoomOutOfOrder,
  type RoomStatus,
  type UpdatableRoomFields,
  isRoomReady,
  roomStatusOf,
} from './domain/room.js';
export {
  RATE_PLAN_ADJUSTMENT_BP_MAX,
  RATE_PLAN_ADJUSTMENT_BP_MIN,
  RATE_PLAN_INCLUDES_MAX_LENGTH,
  RATE_PLAN_NAME_MAX_LENGTH,
  type RatePlan,
  type UpdatableRatePlanFields,
  nightlyRate,
} from './domain/rate-plan.js';
export {
  DEFAULT_RESERVATION_CHANNEL,
  EXPECTED_STATUSES,
  HOLDING_STATUSES,
  RESERVATION_CHANNELS,
  RESERVATION_CHANNEL_MAX_LENGTH,
  RESERVATION_CONTACT_MIN_LENGTH,
  RESERVATION_EMAIL_MAX_LENGTH,
  RESERVATION_GUESTS_MAX,
  RESERVATION_GUEST_NAME_MAX_LENGTH,
  RESERVATION_NIGHTS_MAX,
  RESERVATION_NOTE_MAX_LENGTH,
  RESERVATION_PHONE_MAX_LENGTH,
  RESERVATION_REQUESTS_MAX_LENGTH,
  RESERVATION_SEARCH_MAX_LENGTH,
  RESERVATION_SEARCH_MIN_LENGTH,
  RESERVATION_STATUSES,
  type Reservation,
  type ReservationChangeEvent,
  type ReservationStatus,
  type ReservationStatusChange,
  type ReservationStatusEvent,
  type StayOnRecord,
  type TermsOnRecord,
  UPDATABLE_RESERVATION_FIELDS,
  type UpdatableReservationFields,
  LEFT_UNPAID_KEY,
  type LeftUnpaid,
  UNPAID_REASON_MAX_LENGTH,
  formatReservationCode,
  holdsRoom,
  isExpected,
  nightsOf,
} from './domain/reservation.js';
export type { RoomBoardEntry } from './domain/room-board.js';
export {
  TOURIST_TAX_SUMMER_FIRST_MONTH,
  TOURIST_TAX_SUMMER_LAST_MONTH,
  type BillSettings,
  touristTaxPerPerson,
} from './domain/bill-settings.js';
export {
  CHARGE_DEPARTMENTS,
  STAY_CHARGE_DESCRIPTION_MAX_LENGTH,
  STAY_CHARGE_DESCRIPTION_MIN_LENGTH,
  STAY_CHARGE_REASON_MAX_LENGTH,
  type ChargeDepartment,
  type StayCharge,
} from './domain/stay-charge.js';
export {
  BILL_DEPARTMENTS,
  BILL_LINE_KEY_PATTERN,
  type BillDepartment,
  type BillLine,
  type BillNumber,
  type BillPart,
  type BillTax,
  type GuestBill,
  INVOICE_WORDS,
  isMovable,
  nightsCharged,
} from './domain/guest-bill.js';
export {
  INVOICE_CANCELLATION_REASON_MAX_LENGTH,
  INVOICE_PAYMENT_METHODS,
  type InvoicePaymentMethod,
  type StayInvoice,
  type StayInvoiceCancellation,
  isStanding,
} from './domain/stay-invoice.js';

// Reads.
export {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type RoomTypeCursor,
  type RoomTypeListFilters,
  type RoomTypePage,
  findRoomTypeById,
  listRoomTypes,
} from './infrastructure/repositories/room-type-repository.js';
export {
  type RoomCursor,
  type RoomListFilters,
  type RoomPage,
  findRoomById,
  listRooms,
} from './infrastructure/repositories/room-repository.js';
export {
  type RatePlanCursor,
  type RatePlanListFilters,
  type RatePlanPage,
  findRatePlanById,
  listRatePlans,
} from './infrastructure/repositories/rate-plan-repository.js';
export {
  type ReservationCursor,
  type ReservationDetails,
  type ReservationListFilters,
  type ReservationPage,
  findReservationById,
  findReservationDetails,
  listReservations,
  searchReservations,
} from './infrastructure/repositories/reservation-repository.js';
export {
  type BookingOptions,
  type FrontDesk,
  type RoomBoard,
  type RoomChoice,
  type RoomWithStays,
  readBookingOptions,
  readFrontDesk,
  readRoom,
  readRoomBoard,
  readRoomChoices,
} from './services/read-rooms.js';

// Services.
export type { AccommodationDeps } from './services/accommodation-deps.js';
export type { BusinessUnitGateError } from './services/require-active-business-unit.js';
export {
  type CreateRoomTypeError,
  type CreateRoomTypeInput,
  type RoomTypeLifecycleError,
  type UpdateRoomTypeError,
  createRoomType,
  deactivateRoomType,
  reactivateRoomType,
  updateRoomType,
} from './services/room-types.js';
export {
  type CreateRoomError,
  type CreateRoomInput,
  type RoomLifecycleError,
  type RoomTypeForRoomError,
  type UpdateRoomError,
  createRoom,
  deactivateRoom,
  reactivateRoom,
  updateRoom,
} from './services/rooms.js';
export {
  type CreateRatePlanError,
  type CreateRatePlanInput,
  type RatePlanLifecycleError,
  type UpdateRatePlanError,
  createRatePlan,
  deactivateRatePlan,
  reactivateRatePlan,
  updateRatePlan,
} from './services/rate-plans.js';
export {
  type CreateReservationError,
  type CreateReservationInput,
  type CreatedReservation,
  createReservation,
} from './services/create-reservation.js';
export {
  type ChangeReservationRoomError,
  type ChangeReservationStatusError,
  type ReservationNotFoundError,
  changeReservationRoom,
  changeReservationStatus,
} from './services/change-reservation.js';
export {
  type ChangeReservationDatesError,
  type ReservationInTheWay,
  type ReservationNotChangeableError,
  type ReservationWithNewDates,
  changeReservationDates,
} from './services/change-reservation-dates.js';
export {
  type ChangeReservationTermsError,
  type ReservationWithNewTerms,
  type TermsPrice,
  changeReservationTerms,
} from './services/change-reservation-terms.js';
export { type UpdateReservationError, updateReservation } from './services/update-reservation.js';
export {
  type CheckInError,
  type CheckOutError,
  checkInGuest,
  checkOutGuest,
} from './services/check-in.js';
export type { RoomNotReadyError } from './services/room-steps.js';
export {
  type RoomSetOutOfOrder,
  type SetRoomHousekeepingStatusError,
  type SetRoomOutOfOrderError,
  type StuckReservation,
  returnRoomToService,
  setRoomHousekeepingStatus,
  setRoomOutOfOrder,
} from './services/room-state.js';
export {
  type AddStayChargeError,
  type BillAlreadyInvoicedError,
  type BillNotSetUpError,
  type GuestBillOfStay,
  type MoveBillLinesError,
  type ReadGuestBillError,
  type RemoveStayChargeError,
  type SetBillSettingsError,
  type UnpaidStay,
  addStayCharge,
  getBillSettings,
  moveBillLines,
  readGuestBill,
  readUnpaidStays,
  removeStayCharge,
  setBillSettings,
  unpaidBills,
} from './services/guest-bill.js';
export {
  type PaidStayBill,
  type PayStayBillError,
  payStayBill,
} from './services/pay-stay-bill.js';
export {
  type CancelStayInvoiceError,
  type CancelledStayInvoice,
  cancelStayInvoice,
} from './services/cancel-stay-invoice.js';
export { minibarItems } from './infrastructure/db/tables/minibar.js';
export {
  MINIBAR_ITEM_NAME_MAX_LENGTH,
  MINIBAR_LATE_DAYS,
  MINIBAR_QUANTITY_MAX,
  type MinibarCheck,
  type MinibarItem,
  type UpdatableMinibarItemFields,
} from './domain/minibar.js';
export {
  type CreateMinibarItemError,
  type MinibarItemLifecycleError,
  type SetMinibarItemTaxClassError,
  type UpdateMinibarItemError,
  createMinibarItem,
  deactivateMinibarItem,
  listMinibarItems,
  reactivateMinibarItem,
  setMinibarItemTaxClass,
  updateMinibarItem,
} from './services/minibar-items.js';
export {
  type MinibarRoom,
  type RecordMinibarCheckError,
  type RecordedMinibarCheck,
  readLastMinibarCheck,
  readMinibarRooms,
  recordMinibarCheck,
} from './services/minibar.js';
export { foundItems } from './infrastructure/db/tables/found-items.js';
export {
  FOUND_ITEMS_CLOSED_REACH_DAYS,
  FOUND_ITEM_CLOSING_NOTE_MAX_LENGTH,
  FOUND_ITEM_DESCRIPTION_MAX_LENGTH,
  FOUND_ITEM_OUTCOMES,
  FOUND_ITEM_STATUSES,
  FOUND_ITEM_STORAGE_MAX_LENGTH,
  type FoundItem,
  type FoundItemClosing,
  type FoundItemOutcome,
  type FoundItemStatus,
  type UpdatableFoundItemFields,
  needsClosingNote,
} from './domain/found-item.js';
export {
  type CloseFoundItemError,
  type FoundItemClosedError,
  type FoundItemEntry,
  type FoundItemNotFoundError,
  type FoundItemStay,
  type RegisterFoundItemError,
  type UpdateFoundItemError,
  closeFoundItem,
  listFoundItems,
  registerFoundItem,
  updateFoundItem,
} from './services/found-items.js';
export { housekeepingTasks } from './infrastructure/db/tables/housekeeping-tasks.js';
export {
  HOUSEKEEPING_ISSUE_MAX_LENGTH,
  HOUSEKEEPING_TASK_KINDS,
  HOUSEKEEPING_TASK_STATUSES,
  type HousekeepingTask,
  type HousekeepingTaskKind,
  type HousekeepingTaskStatus,
  isOpenTask,
  tasksOnBoard,
} from './domain/housekeeping-task.js';
export {
  type AssignHousekeepingTaskError,
  type CompleteHousekeepingTaskError,
  type HousekeepingBoard,
  type MyHousekeepingTasks,
  type HousekeepingBoardTask,
  type HousekeepingStaff,
  type InspectHousekeepingTaskError,
  type StartHousekeepingTaskError,
  assignHousekeepingTask,
  completeHousekeepingTask,
  inspectHousekeepingTask,
  readHousekeepingBoard,
  readMyHousekeepingTasks,
  readHousekeepingTask,
  startHousekeepingTask,
} from './services/housekeeping.js';

// The guests of a stay (ADR 0027). All of a guest is personal data:
// never log one.
export { stayGuests } from './infrastructure/db/tables/stay-guests.js';
export { COUNTRIES, EU_MEMBERS, isCountryCode } from './domain/countries.js';
export {
  DOCUMENT_NUMBER_MAX_LENGTH,
  DOCUMENT_TYPES,
  type DocumentType,
  GUEST_ADDRESS_MAX_LENGTH,
  GUEST_CITY_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  GUEST_SEXES,
  type GuestParticulars,
  type GuestSex,
  type InvalidGuestError,
  MAX_GUESTS_PER_STAY,
  type StayGuest,
  TAX_EXEMPTIONS,
  type TaxExemption,
  type UpdatableStayGuestFields,
  ageOn,
} from './domain/stay-guest.js';
export {
  type GuestsOfStay,
  type StayGuestNotFoundError,
  type StayToRegister,
  type WriteStayGuestError,
  addStayGuest,
  listStayGuests,
  readStaysToRegister,
  removeStayGuest,
  updateStayGuest,
} from './services/stay-guests.js';
export {
  type ExemptionBasis,
  FULL_TAX_FROM_AGE,
  HALF_TAX_FROM_AGE,
  type TouristTaxOfNight,
  halfOf,
  taxOfGuest,
  touristTaxOfNight,
} from './domain/tourist-tax.js';
export {
  type ArrivalReport,
  type DepartureReport,
  GUEST_REGISTRATION_MODES,
  type GuestRegistrationMode,
  type GuestRegistrationPort,
  type GuestReportOutcome,
  type ReportStatus,
  createSimulatedGuestRegistration,
  reportStatusOf,
} from './domain/guest-registration.js';
export {
  type GuestReportRun,
  reportGuestsAfterCommit,
  retryGuestReports,
} from './services/guest-reports.js';

export { type RoomNights, countRoomNights } from './domain/room-nights.js';
export { readRoomNights } from './services/room-nights.js';
export {
  type AccommodationFindings,
  REGISTER_WITHIN_MS,
  readAccommodationFindings,
} from './services/read-accommodation-findings.js';
export { type NightFigures, nightFigures } from './domain/night-figures.js';
export { type HotelToday, readHotelToday } from './services/read-hotel-today.js';
export {
  type HotelRevenue,
  type NightTotals,
  REVENUE_PERIODS,
  type RevenuePeriod,
  type RevenueStay,
  buildHotelRevenue,
} from './domain/hotel-revenue.js';
export { type HotelRevenueReport, readHotelRevenue } from './services/read-hotel-revenue.js';
