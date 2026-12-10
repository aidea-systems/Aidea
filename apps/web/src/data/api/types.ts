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

/** GET /v1/staff. Only what this app reads of each staff member. */
export interface StaffPageResponse {
  staff: { id: string }[]
  nextCursor: string | null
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

/** GET /v1/overview?from=&to=&granularity=. Only what the group layer reads. Amounts are whole minor units, without tax. */
export interface OverviewResponse {
  businessUnits: {
    businessUnit: { id: string }
    /** One entry per currency with figures on the line; none when nothing was posted. */
    totals: { currency: string; revenue: number; expenses: number; result: number }[]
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
  status: 'booked' | 'confirmed' | 'cancelled' | 'no-show'
  /** Every status it had. `by` is a user's id. */
  history: { status: 'booked' | 'confirmed' | 'cancelled' | 'no-show'; at: string; by: string; note: string | null }[]
}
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

/** The little of a reservation that the room board shows beside a room. */
export interface RoomHoldResponse {
  reservationId: string
  code: string
  guestName: string
  arrival: string
  departure: string
}
/** GET .../accommodation/room-board: each room with who holds it tonight and who holds it next. */
export interface RoomBoardResponse {
  /** The venue's own calendar date the board was read for. */
  today: string
  rooms: { id: string; number: string; floor: number; roomTypeId: string; roomTypeName: string; tonight: RoomHoldResponse | null; next: RoomHoldResponse | null }[]
}

/** GET .../accommodation/reservations/:id/room-choices */
export interface RoomChoicesResponse {
  rooms: { id: string; number: string; floor: number; held: boolean }[]
}
