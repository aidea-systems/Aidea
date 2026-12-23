/**
 * The answers of the API that this app reads, as the API sends them. Written
 * by hand from the routes in apps/api; when a route changes its answer, the
 * type here changes with it. Repositories turn these into the view shapes the
 * screens were built for.
 */

export type ApiIndustry = 'hotel' | 'cafe' | 'restaurant' | 'nightclub'

/** GET /v1/organization */
export interface OrganizationResponse {
  /** The tenant. */
  group: { id: string; name: string }
  /** Sorted by name. */
  legalEntities: { id: string; name: string; oib: string; isActive: boolean }[]
  /** In tree order: legal entity by legal entity, each unit followed by its outlets. */
  businessUnits: {
    id: string
    legalEntityId: string
    /** Set for an outlet: the unit it is inside. */
    parentUnitId: string | null
    name: string
    industry: ApiIndustry
    city: string | null
    address: string | null
    /** 0 to 23, in the venue's local time. */
    businessDayStartHour: number
    isActive: boolean
  }[]
}

/** GET /v1/business-units/:id/modules, and the answer of its enable and disable actions. */
export interface ModuleStatesResponse {
  modules: { key: string; alwaysOn: boolean; enabled: boolean; dependsOn: string[] }[]
}

/** GET /v1/me: who is signed in, and the roles they hold. */
export interface MeResponse {
  userId: string
  tenantId: string
  /** The name on the user's profile. Null until an owner gives one. */
  name: string | null
  /** The staff member this user is, when an owner has said so. */
  staffMember: { id: string; name: string } | null
  grants: {
    /** Null only under the API's development bypass, which holds no grant. */
    id: string | null
    /** A role of the server (apps/api/src/access.ts). The ids are those of core/access, plus `till-device`. */
    roleId: string
    /** The place as GET /v1/organization names it: the group's id, a company's or a venue's. */
    at: string
    withOutlets: boolean
  }[]
}

/** A grant as Administration > Users reads it: a role at a place, and since when. */
export interface UserGrantResponse {
  id: string
  userId: string
  roleId: string
  /** The place as GET /v1/organization names it. */
  at: string
  withOutlets: boolean
  grantedAt: string
  revokedAt: string | null
}

/** One user of GET /v1/users, and the answer of PATCH /v1/users/:userId. */
export interface UserResponse {
  userId: string
  name: string | null
  /** The address the person was added with. Shown, never used. */
  email: string | null
  staffMember: { id: string; name: string } | null
  grants: UserGrantResponse[]
}

/** GET /v1/users: for an owner. */
export interface UsersResponse {
  /** The roles that can be handed out, in the order to offer them. */
  roles: string[]
  users: UserResponse[]
}

/** GET /v1/user-names: who is who, for a history that says who made a change. */
export interface UserNamesResponse {
  users: { userId: string; name: string | null }[]
}

/** GET /v1/business-units/:unitId/staff-names: the people who work at a venue, by name, and nothing else about them. */
export interface StaffNamesResponse {
  items: { id: string; name: string }[]
}

/** GET /v1/staff. Only what this app reads of each staff member. */
export interface StaffPageResponse {
  staff: { id: string; name: string }[]
  nextCursor: string | null
}

/** GET /v1/business-units/:unitId/staff: a venue's staff for its Employees screen. Never the OIB, only whether one is on record. */
export interface VenueStaffResponse {
  staff: { id: string; name: string; hasOib: boolean; businessUnitIds: string[]; permissions: string[]; isActive: boolean }[]
}

/** GET /v1/staff/:id and the answer to every change of a staff member. Only what this app reads. For the owner. */
export interface StaffMemberResponse {
  id: string
  name: string
  oib: string | null
  businessUnitIds: string[]
  permissions: string[]
  isActive: boolean
}

/** POST /v1/business-units/:unitId/staff/:id/sessions: a person logged in with their PIN. The token is sent this once. */
export interface StartedStaffSessionResponse {
  token: string
  expiresAt: string
  staffMember: { id: string; name: string }
}

/** GET /v1/business-units/:unitId/till/registers. Only what this app reads of each register. */
export interface TillRegistersResponse {
  registers: {
    id: string
    cashRegister: { code: string; name: string; premisesCode: string }
    /** Would a receipt from this register be accepted right now? An open shift is asked separately. */
    canSell: boolean
    isActive: boolean
  }[]
}

/**
 * GET /v1/business-units/:unitId/till/receipts/:id. Only what this app reads
 * of a receipt: a hotel guest's invoice is one. Amounts are whole minor units
 * in `currency`.
 */
export interface TillReceiptResponse {
  id: string
  /** As printed: number/premises/register. */
  receiptNumber: string
  issuedAt: string
  operatorName: string
  paymentMethod: 'cash' | 'card'
  currency: string
  total: number
  /** What on it is neither revenue nor a base for VAT: a guest's tourist tax. */
  totalPassThrough: number
  lines: { lineNumber: number; articleName: string; articleGroupName: string | null; quantity: number; unitPrice: number; lineTotal: number; passThrough: boolean }[]
  taxes: { vatRateBp: number; consumptionTaxRateBp: number; gross: number; net: number; vat: number; consumptionTax: number }[]
  fiscal: {
    status: 'pending' | 'fiscalized'
    zki: string | null
    jir: string | null
    /** The sentence that must be shown with a receipt no tax authority has seen. Null otherwise. */
    notice: string | null
  }
  /** `cancellation` for the receipt that takes another back; then `cancels` names that one and `cancellationReason` says why. */
  kind: 'sale' | 'cancellation'
  cancels: { id: string; receiptNumber: string; issuedAt: string } | null
  cancellationReason: string | null
  /**
   * Who issued it, as a printed receipt says it: the company and the premises its register is in.
   * Read from the company's records as they are now, not stored with the receipt.
   */
  issuer: {
    name: string
    oib: string
    premises: { code: string; name: string; address: { street: string; postalCode: string; city: string; country: string } }
  }
  /**
   * The business the receipt is made out to: its name, its address in one line and its OIB, as stored with
   * the receipt. Null for a receipt to nobody in particular, which is every receipt of a counter.
   */
  buyer: { name: string; address: string; oib: string } | null
}

/** GET /v1/business-units/:unitId/till/trading-day. Sales are whole minor units, without tax. */
export interface TradingFiguresResponse {
  sales: number
  transactions: number
  items: number
}
export interface TradingDayResponse {
  /** YYYY-MM-DD: the unit's current business day, and the same weekday a week earlier. */
  businessDate: string
  comparableDate: string
  /** The moment the figures are of. */
  asOf: string
  /** One entry per currency with a receipt on either day: normally one, none without receipts. */
  currencies: {
    currency: string
    today: TradingFiguresResponse
    /** The earlier day up to the same local clock time. */
    comparableSoFar: TradingFiguresResponse
    comparableWholeDay: TradingFiguresResponse
    hours: { hour: number; reached: boolean; today: TradingFiguresResponse; comparable: TradingFiguresResponse }[]
  }[]
}

/** GET /v1/business-units/:unitId/catalog/article-groups and .../articles: only what the Menu screen reads. */
export interface ArticleGroupsResponse {
  articleGroups: { id: string; name: string }[]
  nextCursor: string | null
}
export interface ArticlesResponse {
  articles: {
    id: string
    articleGroupId: string
    name: string
    /** For one piece, tax included, in whole minor units. */
    price: { amount: number; currency: string }
  }[]
  nextCursor: string | null
}

/** GET /v1/business-units/:unitId/till/article-sales?from=&to=. Sales are whole minor units, without tax. */
export interface ArticleSalesResponse {
  from: string
  to: string
  /** Only articles with a receipt line in the range; a cancellation's pieces are negative. */
  articles: { articleId: string; currency: string; quantity: number; sales: number }[]
}

/** GET /v1/business-units/:id/till/sales?from=&to=. Amounts are whole minor units, without tax; a cancellation is negative where it was made. */
export interface SalesResponse {
  from: string
  to: string
  /** The hour the venue's business day starts at. */
  dayStartHour: number
  /** One per business date and currency with receipts. */
  days: { businessDate: string; currency: string; sales: number; transactions: number; items: number }[]
  /** One per business date, currency and local clock hour with receipts. */
  hours: { businessDate: string; hour: number; currency: string; sales: number; transactions: number; items: number }[]
}

/** GET /v1/business-units/:id/table-service/floor. Only what the screens read. Totals are whole minor units at today's prices, tax included. */
export interface FloorResponse {
  areas: {
    id: string
    name: string
    tables: {
      id: string
      label: string
      seats: number
      shape: 'round' | 'square' | 'rect'
      /** The table's centre on its area's plan, in whole percent. null for a table nobody has placed. */
      position: { x: number; y: number } | null
      openTab: { id: string; openedAt: string; pieces: number; totals: { currency: string; amount: number }[] } | null
    }[]
  }[]
}

/** GET /v1/business-units/:id/table-service/tables/:tableId/tab. Only what the screens read; `tab` is null for a free table. */
export interface TableTabResponse {
  tab: {
    id: string
    openedAt: string
    pieces: number
    totals: { currency: string; amount: number }[]
    items: { articleId: string; articleName: string; quantity: number; currency: string; unitPrice: number; lineTotal: number; onSale: boolean }[]
  } | null
}

/** GET /v1/overview?from=&to=&granularity=. Only what the group layer reads. Amounts are whole minor units, without tax. */
export interface OverviewResponse {
  businessUnits: {
    businessUnit: { id: string }
    /** One entry per currency with figures on the line; none when nothing was posted. */
    totals: { currency: string; revenue: number; expenses: number; result: number }[]
    /** Room nights over the range, for a venue with rooms; null for one without. */
    roomNights: { stayed: number; available: number } | null
  }[]
}

/** A price of the accommodation module: whole minor units, per room per night, VAT included. */
export interface PriceResponse {
  amount: number
  currency: string
}

/** A reservation: GET/POST .../accommodation/reservations, and the answer to every change of one. */
export interface ReservationResponse {
  id: string
  businessUnitId: string
  /** As people say it: R-00042. */
  code: string
  guestName: string
  guestEmail: string | null
  guestPhone: string | null
  adults: number
  children: number
  roomTypeId: string
  roomTypeName: string
  /** The room it holds; for a cancelled reservation or a no-show, the room it held. */
  roomId: string
  roomNumber: string
  /** YYYY-MM-DD. The nights are from `arrival` up to, not including, `departure`. */
  arrival: string
  departure: string
  nights: number
  ratePlanId: string
  ratePlanName: string
  rate: PriceResponse
  channel: string
  requests: string | null
  status: ReservationStatusResponse
  /** The moments of check-in and check-out: set once the guest is in the house, and once they have left. */
  checkedInAt: string | null
  checkedOutAt: string | null
  /** Every status it had. `by` is a user's id. */
  history: { status: ReservationStatusResponse; at: string; by: string; note: string | null }[]
  /** Every change of its dates and every correction of its guest, oldest first. */
  changes: ReservationChangeResponse[]
}
/** A stay's dates and room as a line of history keeps them: YYYY-MM-DD and the room's number. */
export interface StayOnRecordResponse {
  arrival: string
  departure: string
  room: string
}
/** What a reservation was sold as, by the names of the day: its room type, rate plan, room, and price per night. */
export interface StayTermsResponse {
  roomType: string
  ratePlan: string
  room: string
  rate: PriceResponse
}
/** A correction names the fields that changed, never their values. `by` is a user's id. */
export type ReservationChangeResponse =
  | { kind: 'dates'; at: string; by: string; from: StayOnRecordResponse; to: StayOnRecordResponse }
  | { kind: 'terms'; at: string; by: string; from: StayTermsResponse; to: StayTermsResponse }
  | { kind: 'guest'; at: string; by: string; fields: ('guestName' | 'guestEmail' | 'guestPhone' | 'adults' | 'children' | 'requests')[] }
/** POST .../reservations/:id/dates and .../terms: the reservation, and the number of the room it held before when it now holds another. */
export type ReservationWithNewDatesResponse = ReservationResponse & { movedFromRoom: string | null }
export type ReservationStatusResponse = 'booked' | 'confirmed' | 'in-house' | 'checked-out' | 'cancelled' | 'no-show'
export interface ReservationsResponse {
  reservations: ReservationResponse[]
  nextCursor: string | null
}

/** GET .../accommodation/booking-options */
export interface BookingOptionsResponse {
  roomTypes: { id: string; name: string; capacity: number; rate: PriceResponse }[]
  /** `adjustmentBp`: signed basis points of the room type's price. */
  ratePlans: { id: string; name: string; includes: string | null; adjustmentBp: number }[]
  channels: string[]
}

/**
 * What a hotel lets, as whoever runs it sets it up: `GET .../accommodation/room-types`,
 * `/rooms` and `/rate-plans`, each a page of a list (`?includeInactive=true` for those
 * switched off too), and the answer to adding, changing, deactivating and reactivating one.
 */
export interface RoomTypeResponse {
  id: string
  name: string
  /** How many people a room of the type sleeps. */
  capacity: number
  /** Per room per night, VAT included. */
  rate: PriceResponse
  sortOrder: number
  isActive: boolean
}
export interface RoomTypesResponse {
  roomTypes: RoomTypeResponse[]
  nextCursor: string | null
}
export interface RoomResponse {
  id: string
  roomTypeId: string
  number: string
  floor: number
  isActive: boolean
}
export interface RoomsResponse {
  rooms: RoomResponse[]
  nextCursor: string | null
}
export interface RatePlanResponse {
  id: string
  name: string
  includes: string | null
  /** Signed basis points of the room type's price: 1500 is 15 % more. */
  adjustmentBp: number
  sortOrder: number
  isActive: boolean
}
export interface RatePlansResponse {
  ratePlans: RatePlanResponse[]
  nextCursor: string | null
}

/** A department of a bill a charge can be added under. */
export type ChargeDepartmentResponse = Exclude<BillDepartmentResponse, 'room' | 'tourist-tax'>
/**
 * GET and PUT .../accommodation/bill-settings: what a bill is worked out from.
 * A PUT replaces them whole. `touristTax` is per person per night in minor
 * units, `summer` for nights from 1 April to 30 September.
 */
export interface BillSettingsResponse {
  roomTaxClassId: string
  /** A department left out, or null, has no tax class and cannot be charged. */
  departmentTaxClasses: Partial<Record<ChargeDepartmentResponse, string | null>>
  touristTaxAccountId: string | null
  touristTax: { summer: number; winter: number; currency: string }
}

/** GET /v1/tax-classes: the tax classes of the group's companies. Rates are whole basis points. Read by an owner only. */
export interface TaxClassResponse {
  id: string
  legalEntityId: string
  name: string
  vatRateBp: number
  consumptionTaxRateBp: number
  isActive: boolean
}
export interface TaxClassesResponse {
  taxClasses: TaxClassResponse[]
  nextCursor: string | null
}
/** GET /v1/accounts: the ledger accounts of the group's companies. Read by an owner only. */
export interface LedgerAccountResponse {
  id: string
  legalEntityId: string
  code: string
  name: string
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'
  isPostable: boolean
  isActive: boolean
}
export interface LedgerAccountsResponse {
  accounts: LedgerAccountResponse[]
  nextCursor: string | null
}

/** The little of a reservation that the room board shows beside a room. */
export interface RoomHoldResponse {
  reservationId: string
  code: string
  guestName: string
  arrival: string
  departure: string
  status: ReservationStatusResponse
}
/** The one status a room shows. `occupied` is worked out from the guest in it; nobody sets it. */
export type RoomStatusResponse = 'occupied' | 'inspected' | 'clean' | 'dirty' | 'out-of-order'
/** A room as the reception sees it: an entry of the room board, and the answer to every change of a room's state. */
export interface RoomBoardEntryResponse {
  id: string
  number: string
  floor: number
  roomTypeId: string
  roomTypeName: string
  isActive: boolean
  status: RoomStatusResponse
  housekeepingStatus: 'clean' | 'inspected' | 'dirty'
  outOfOrder: { since: string; reason: string; by: string } | null
  /** The reservation whose guest is in the room. */
  guest: RoomHoldResponse | null
  /** The next reservation due into the room: today, later, or late. */
  next: RoomHoldResponse | null
}
/** GET .../accommodation/room-board */
export interface RoomBoardResponse {
  /** The venue's own calendar date the board was read for. */
  today: string
  rooms: RoomBoardEntryResponse[]
}
/** GET .../accommodation/room-board/:id */
export interface RoomDetailResponse {
  today: string
  room: RoomBoardEntryResponse
  /** Newest first: the stays it had, and those arriving within two weeks. */
  stays: { reservationId: string; code: string; guestName: string; arrival: string; departure: string; status: ReservationStatusResponse }[]
}
/** POST .../accommodation/rooms/:id/out-of-order */
export interface RoomOutOfOrderResponse {
  room: RoomBoardEntryResponse
  /** The reservations that held the room, each with the room it was moved to. */
  moved: { reservationId: string; code: string; toRoomNumber: string }[]
}

/** GET .../accommodation/reservations/:id/room-choices */
export interface RoomChoicesResponse {
  rooms: { id: string; number: string; floor: number; held: boolean; status: RoomStatusResponse; ready: boolean }[]
}

/** GET .../accommodation/front-desk */
export interface FrontDeskResponse {
  today: string
  arrivals: ReservationResponse[]
  inHouse: ReservationResponse[]
  departures: ReservationResponse[]
  checkedInToday: number
  checkedOutToday: number
  rooms: { total: number; ready: number; occupied: number; outOfOrder: number }
}

/** A department of a guest's bill. The first two are worked out by the server; the rest are added by hand. */
export type BillDepartmentResponse = 'room' | 'tourist-tax' | 'minibar' | 'restaurant' | 'bar' | 'laundry' | 'other'
/**
 * GET .../accommodation/reservations/:id/bill, and the answer to every change of a bill.
 * Every amount is a whole number of minor units in `currency`, VAT included. It is not an invoice.
 */
export interface GuestBillResponse {
  reservation: ReservationResponse
  today: string
  currency: string
  nights: number
  lines: {
    /** How the line is named when it is moved to the other bill. */
    key: string
    kind: 'night' | 'tourist-tax' | 'charge' | 'removal'
    date: string
    department: BillDepartmentResponse
    /** What a person wrote; null for a room night and the tourist tax. */
    description: string | null
    amount: number
    bill: 1 | 2
    /**
     * For the tourist tax: who pays at which amount (`reduced` is the half
     * for ages 12 to 17), and who pays nothing on which basis. Null for
     * every other line.
     */
    touristTax: {
      parts: { unitAmount: number; persons: number; reduced: boolean }[]
      exempt: { basis: string; persons: number }[]
    } | null
    chargeId: string | null
    removesChargeId: string | null
    reason: string | null
    /** A charge that was taken off again. */
    removed: boolean
  }[]
  total: number
  touristTax: number
  /** What the invoices come to, and what is still to pay. */
  paid: number
  balance: number
  /** The standing invoices of its bills: receipts of the till. Bill 1 before bill 2. */
  invoices: StayInvoiceResponse[]
  /** Invoices that were cancelled. The bills they paid are open again, or paid anew. */
  cancelledInvoices: StayInvoiceResponse[]
  bills: {
    bill: 1 | 2
    total: number
    paid: number
    balance: number
    /** Set once the bill is paid. From then on nothing on it moves. */
    invoice: StayInvoiceResponse | null
    touristTax: number
    /** Everything but the tourist tax, by pair of rates in basis points. */
    taxes: { vatRateBp: number; consumptionTaxRateBp: number; gross: number; net: number; vat: number; consumptionTax: number }[]
  }[]
  byDepartment: { department: BillDepartmentResponse; amount: number }[]
  /** The departments a charge can be added under at this venue. */
  chargeableDepartments: BillDepartmentResponse[]
  repeated?: boolean
  /** On the answer to a payment: the invoice it made. On the answer to a cancellation: the invoice, cancelled. */
  invoice?: StayInvoiceResponse
}

/** The record that a bill of a stay was paid: which receipt of the till is its invoice. */
export interface StayInvoiceResponse {
  id: string
  reservationId: string
  bill: 1 | 2
  receiptId: string
  /** As printed: number/premises/register. */
  receiptNumber: string
  issuedAt: string
  total: number
  currency: string
  paymentMethod: 'cash' | 'card'
  /** Null while the invoice stands. Once cancelled: when, why, and the receipt of the till that takes it back. */
  cancellation: { at: string; by: string; reason: string; receiptId: string; receiptNumber: string } | null
}

/** GET .../accommodation/unpaid-stays: stays that ended with something still to invoice, the first to leave at the top. */
export interface UnpaidStaysResponse {
  stays: {
    reservation: ReservationResponse
    owed: number
    currency: string
    bills: (1 | 2)[]
    leftAt: string
    leftBy: string
    /** What the reception said when the guest left without paying or when an invoice was cancelled; null when one of two bills was paid, or a charge came after the stay. */
    reason: string | null
    /** The number of the invoice whose cancellation opened the bill again, or null. */
    cancelledInvoice: string | null
  }[]
}

/**
 * A housekeeping task: one clean of one room. `status` is how far it is;
 * `roomStatus` is the one status a screen shows for the room. `priority`: a
 * guest is due into the room today, or was due earlier. No guest's name.
 */
export interface HousekeepingTaskResponse {
  id: string
  roomId: string
  roomNumber: string
  floor: number
  roomTypeName: string
  roomStatus: RoomStatusResponse
  kind: 'checkout'
  status: 'pending' | 'in-progress' | 'done' | 'inspected'
  priority: boolean
  reservationId: string | null
  assigneeStaffMemberId: string | null
  assigneeName: string | null
  startedAt: string | null
  completedAt: string | null
  completedBy: string | null
  issue: string | null
  inspectedAt: string | null
  inspectedBy: string | null
}

/** GET .../accommodation/housekeeping: the board of the venue's own date. */
export interface HousekeepingBoardResponse {
  today: string
  tasks: HousekeepingTaskResponse[]
  staff: { id: string; name: string; open: number; finished: number }[]
}

/** A room attendant's own rooms: GET .../accommodation/housekeeping/mine. `staffMember` is null for someone who is no staff member here. */
export interface MyHousekeepingResponse {
  today: string
  staffMember: { id: string; name: string } | null
  tasks: HousekeepingTaskResponse[]
}

/** GET .../accommodation/minibar/rooms: the rooms whose guest leaves today, and what is offered. No guest, no price. */
export interface MinibarRoomsResponse {
  rooms: { roomId: string; roomNumber: string; floor: number; checkedAt: string | null }[]
  items: { id: string; name: string }[]
}
/** GET .../accommodation/reservations/:id/minibar. */
export interface StayMinibarResponse {
  offered: boolean
  lastCheck: { at: string; by: string; byName: string | null; pieces: number } | null
}
/** An item of .../accommodation/minibar/items. `taxClassId` null: the minibar's class of the bill settings. */
export interface MinibarItemResponse {
  id: string
  name: string
  price: PriceResponse
  taxClassId: string | null
  sortOrder: number
  isActive: boolean
}

/** POST .../accommodation/found-items: what whoever registered an item is told. It names no stay. */
export interface RegisteredFoundItemResponse {
  id: string
  description: string
  /** Null for a public area. */
  roomId: string | null
  roomNumber: string | null
  storage: string
  status: 'stored' | 'returned' | 'handed-over' | 'disposed'
  foundAt: string
}

/** An item of GET .../accommodation/found-items, for a reader who may see guests. A description and a note can name a person. */
export interface FoundItemResponse extends RegisteredFoundItemResponse {
  foundBy: string
  foundByName: string | null
  /** The stay that last left the room. `checkedOutAt` is null for a guest who was moved to another room. */
  lastStay: { reservationId: string; code: string; checkedOutAt: string | null } | null
  closing: { at: string; by: string; byName: string | null; note: string | null } | null
}

/** One guest of a stay, as the API reads them back. Personal data: shown at the reception, kept nowhere else. */
export interface StayGuestResponse {
  id: string
  givenName: string
  surname: string
  sex: 'female' | 'male'
  /** YYYY-MM-DD. */
  dateOfBirth: string
  /** ISO 3166-1 alpha-3, like the two other countries. */
  countryOfBirth: string
  cityOfBirth: string
  citizenship: string
  countryOfResidence: string
  cityOfResidence: string
  residenceAddress: string | null
  documentType: string
  /** Null once it has been erased, after the guest's departure was reported. */
  documentNumber: string | null
  documentErasedAt: string | null
  /** The basis on which the guest pays no tourist tax, or null. */
  taxExemption: string | null
  /** Where the guest's two reports to eVisitor stand. While `mode` is `simulated`, nothing reached eVisitor. */
  reports: {
    mode: 'simulated' | null
    arrival: GuestReportResponse
    departure: GuestReportResponse
  }
}

export interface GuestReportResponse {
  status: 'not-due' | 'pending' | 'accepted'
  attempts: number
  /** What the last refusal said, while the report is pending. */
  error: string | null
  reportedAt: string | null
}

/** GET .../accommodation/reservations/:id/guests, and the answer of every write to a stay's guests. */
export interface StayGuestsResponse {
  guests: StayGuestResponse[]
  /** The people the reservation was made for. */
  expected: number
  missing: number
}

/** GET .../accommodation/guest-options: what a guest can be entered with. */
export interface GuestOptionsResponse {
  countries: { code: string; alpha2: string }[]
  sexes: string[]
  documentTypes: string[]
  taxExemptions: string[]
}

/** GET .../accommodation/stays-to-register: stays whose guests are not all entered, the first to check in at the top. */
export interface StaysToRegisterResponse {
  stays: {
    reservationId: string
    code: string
    guestName: string
    roomNumber: string
    status: string
    arrival: string
    departure: string
    checkedInAt: string | null
    checkedOutAt: string | null
    expected: number
    entered: number
    missing: number
    /** Reports due and not accepted yet. */
    pendingReports: number
  }[]
}

/** One finding of GET /v1/exceptions. `at` is when it began; the rest are the facts of its kind. */
export type ExceptionResponse = {
  id: string
  severity: 'critical' | 'warning' | 'info'
  businessUnitId: string
  at: string
} & (
  | { kind: 'receipts-not-fiscalized'; receipts: number }
  | { kind: 'guests-not-registered'; stays: number; refusedReports: number }
  | { kind: 'stays-left-unpaid'; stays: number }
  | { kind: 'arrivals-overdue'; reservations: number }
  | { kind: 'shift-left-open'; shiftId: string; register: { name: string; code: string }; businessDate: string }
  | { kind: 'cash-difference'; shiftId: string; register: { name: string; code: string }; difference: { amount: number; currency: string } }
  | { kind: 'room-out-of-order'; roomId: string; roomNumber: string; reason: string }
)

export interface ExceptionsResponse {
  exceptions: ExceptionResponse[]
}

/** GET .../accommodation/today: the hotel's day for its Today screen. Room revenue is without VAT, in minor units, or null. */
export interface HotelTodayResponse {
  today: string
  tonight: { roomsSold: number; available: number; roomRevenue: { amount: number; currency: string } | null }
  lastNight: { roomsSold: number; available: number; roomRevenue: { amount: number; currency: string } | null }
  arrivals: { arrived: number; expected: number }
  departures: { departed: number; due: number }
  inHouse: { guests: number; rooms: number }
  roomsByStatus: { status: RoomBoardEntryResponse['status']; count: number }[]
  housekeeping: { pending: number; inProgress: number; done: number; inspected: number; total: number; priority: number }
}

type RevenueMoney = { amount: number; currency: string } | null
type RevenueTotalsResponse = { roomsSold: number; available: number; roomRevenue: RevenueMoney }

/** GET .../accommodation/revenue: the hotel's revenue for its Revenue screen. Money is without VAT, in minor units, or null. */
export interface HotelRevenueResponse {
  period: { from: string; to: string; previousFrom: string; previousTo: string }
  current: RevenueTotalsResponse
  previous: RevenueTotalsResponse
  nights: (RevenueTotalsResponse & { date: string })[]
  pace: { weekStart: string; onBooks: number; capacity: number; pickup: number; roomRevenue: RevenueMoney }[]
  channels: { channel: string; due: number; lost: number; stays: number; roomNights: number; roomRevenue: RevenueMoney }[]
  ratePlans: { id: string; name: string; includes: string | null; adjustmentBp: number; isActive: boolean; roomNights: number; roomRevenue: RevenueMoney }[]
}

/** One thing a task is about: a room, a stay. `label` is what to show for it (a room's number). */
export interface TaskLinkResponse {
  module: string
  kind: string
  id: string
  label: string | null
}

/** A task as every task route answers it (apps/api, routes/tasks). The links are the ones the reader may see. */
export interface TaskResponse {
  id: string
  businessUnitId: string
  title: string
  detail: string | null
  department: string
  priority: 'low' | 'normal' | 'high' | 'urgent'
  source: string
  templateId: string | null
  status: 'open' | 'in-progress' | 'done' | 'cancelled'
  dueAt: string
  assigneeStaffMemberId: string | null
  assigneeName: string | null
  startedAt: string | null
  completedAt: string | null
  completedBy: string | null
  cancelledAt: string | null
  cancelledBy: string | null
  cancellationReason: string | null
  links: TaskLinkResponse[]
  history: { status: TaskResponse['status']; at: string; by: string }[]
  createdBy: string
  createdAt: string
  updatedAt: string
}

/** GET .../tasks/tasks: what is still to do, and what was finished or cancelled in the last seven days; or every task about one thing. */
export interface TasksResponse {
  tasks: TaskResponse[]
}

/** GET .../tasks/mine: the tasks of the staff member the signed-in user is, and their departments' untaken ones. */
export interface MyTasksResponse {
  staffMember: { id: string; name: string } | null
  departments: string[]
  tasks: TaskResponse[]
}

/** A handover note: what a department's shift that is ending tells the next one. */
export interface HandoverNoteResponse {
  id: string
  businessUnitId: string
  department: string
  shift: string
  text: string
  writtenAt: string
  writtenBy: string
  /** `null` when the writer has no name on record (the seed writes as the system). */
  writtenByName: string | null
  acknowledgedAt: string | null
  acknowledgedBy: string | null
  acknowledgedByName: string | null
}

/** GET .../tasks/handover: the notes within the reader's reach, the newest first, and the departments they may write for. */
export interface HandoverNotesResponse {
  departments: 'all' | string[]
  notes: HandoverNoteResponse[]
}

/** A kind of request a venue offers, or offered: one it switched off is answered only when asked for (`?includeInactive=true`). */
export interface TaskTemplateResponse {
  id: string
  title: string
  department: string
  priority: 'low' | 'normal' | 'high' | 'urgent'
  dueInMinutes: number
  sortOrder: number
  isActive: boolean
  deactivatedAt: string | null
}

/** GET .../tasks/templates: the kinds of request a venue offers, in the order it offers them. */
export interface TaskTemplatesResponse {
  templates: TaskTemplateResponse[]
}
