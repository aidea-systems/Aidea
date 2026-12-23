import type { Permission } from '../access.js';

/**
 * What a route asks of its caller, and where (ADR 0026, decision 4).
 * `http/lib/access-guard.ts` says what each kind means and enforces it.
 */
export type RouteAccess =
  | { readonly at: 'signed-in' }
  | { readonly at: 'group'; readonly permission: Permission }
  | { readonly at: 'anywhere'; readonly permission: Permission }
  | {
      readonly at: 'unit';
      readonly permission: Permission;
      /** The path parameter that names the venue. */
      readonly param: string;
    };

const SIGNED_IN: RouteAccess = { at: 'signed-in' };
const group = (permission: Permission): RouteAccess => ({ at: 'group', permission });
const anywhere = (permission: Permission): RouteAccess => ({ at: 'anywhere', permission });
const unit = (permission: Permission, param = 'unitId'): RouteAccess => ({
  at: 'unit',
  permission,
  param,
});

/** Where every route of a venue begins. */
const U = '/v1/business-units/:unitId';

/**
 * Every authenticated route, and who may call it.
 *
 * A route missing from this table, or a line here that names no route,
 * stops the process from starting. So this file is the whole answer to
 * "who may call what", and a new route cannot be registered without a
 * decision here.
 *
 * Keys are `"METHOD /path"` with the path as it is registered.
 */
export const ROUTE_ACCESS: Readonly<Record<string, RouteAccess>> = {
  // Who the caller is. Nothing is asked but a valid sign-in.
  'GET /v1/me': SIGNED_IN,
  'GET /whoami': SIGNED_IN,

  // The organisation tree. Anyone who holds a role somewhere; the answer lists only what
  // they reach.
  'GET /v1/organization': anywhere('unit.open'),

  // The owner's overview. Cut to the venues and companies the caller's figures reach.
  'GET /v1/overview': anywhere('figures.read'),
  'GET /v1/exceptions': anywhere('exceptions.read'),

  // The organisation's structure and the module switches: Administration. Asked at the
  // group, except reading one venue's switches, which every screen of that venue needs.
  'GET /v1/business-units': group('organization.manage'),
  'POST /v1/business-units': group('organization.manage'),
  'GET /v1/business-units/:id': group('organization.manage'),
  'PATCH /v1/business-units/:id': group('organization.manage'),
  'POST /v1/business-units/:id/deactivate': group('organization.manage'),
  'GET /v1/business-units/:id/modules': unit('unit.open', 'id'),
  'POST /v1/business-units/:id/modules/:moduleKey/disable': group('organization.manage'),
  'POST /v1/business-units/:id/modules/:moduleKey/enable': group('organization.manage'),
  'POST /v1/business-units/:id/reactivate': group('organization.manage'),
  'POST /v1/legal-entities': group('organization.manage'),
  'GET /v1/presets': group('organization.manage'),

  // Users and their roles: Administration > Users. An owner's, asked at the group.
  'GET /v1/users': group('access.manage'),
  'PATCH /v1/users/:userId': group('access.manage'),
  'POST /v1/users/:userId/grants': group('access.manage'),
  'POST /v1/access-grants/:id/revoke': group('access.manage'),

  // Users' ids and names, for the screens that say who did something.
  'GET /v1/user-names': anywhere('users.names'),

  // Staff records and PINs. Asked at the group: one person works at several venues with
  // one PIN (ADR 0026, decision 6).
  'GET /v1/staff': group('staff.manage'),
  'POST /v1/staff': group('staff.manage'),
  'GET /v1/staff/:id': group('staff.manage'),
  'PATCH /v1/staff/:id': group('staff.manage'),
  'POST /v1/staff/:id/deactivate': group('staff.manage'),
  'POST /v1/staff/:id/pin': group('staff.manage'),
  'POST /v1/staff/:id/reactivate': group('staff.manage'),

  // The financial core. Asked at the group until a screen needs a company's view of it
  // (ADR 0026, decision 6).
  'GET /v1/accounts': group('ledger.read'),
  'POST /v1/accounts': group('ledger.manage'),
  'GET /v1/accounts/:id': group('ledger.read'),
  'PATCH /v1/accounts/:id': group('ledger.manage'),
  'GET /v1/accounts/:id/ancestors': group('ledger.read'),
  'POST /v1/accounts/:id/deactivate': group('ledger.manage'),
  'GET /v1/accounts/:id/descendants': group('ledger.read'),
  'POST /v1/accounts/:id/reactivate': group('ledger.manage'),
  'GET /v1/accounts/:id/subtree': group('ledger.read'),
  'POST /v1/accounts/import': group('ledger.manage'),
  'GET /v1/bank-accounts': group('ledger.read'),
  'POST /v1/bank-accounts': group('ledger.manage'),
  'GET /v1/bank-accounts/:id': group('ledger.read'),
  'PATCH /v1/bank-accounts/:id': group('ledger.manage'),
  'POST /v1/bank-accounts/:id/deactivate': group('ledger.manage'),
  'POST /v1/bank-accounts/:id/reactivate': group('ledger.manage'),
  'GET /v1/business-premises': group('ledger.read'),
  'POST /v1/business-premises': group('ledger.manage'),
  'GET /v1/business-premises/:id': group('ledger.read'),
  'PATCH /v1/business-premises/:id': group('ledger.manage'),
  'POST /v1/business-premises/:id/deactivate': group('ledger.manage'),
  'POST /v1/business-premises/:id/reactivate': group('ledger.manage'),
  'GET /v1/cash-registers': group('ledger.read'),
  'POST /v1/cash-registers': group('ledger.manage'),
  'GET /v1/cash-registers/:id': group('ledger.read'),
  'PATCH /v1/cash-registers/:id': group('ledger.manage'),
  'POST /v1/cash-registers/:id/deactivate': group('ledger.manage'),
  'POST /v1/cash-registers/:id/reactivate': group('ledger.manage'),
  'GET /v1/parties': group('ledger.read'),
  'POST /v1/parties': group('ledger.manage'),
  'GET /v1/parties/:id': group('ledger.read'),
  'PATCH /v1/parties/:id': group('ledger.manage'),
  'POST /v1/parties/:id/deactivate': group('ledger.manage'),
  'POST /v1/parties/:id/reactivate': group('ledger.manage'),
  'POST /v1/parties/:id/tax-ids': group('ledger.manage'),
  'DELETE /v1/parties/:id/tax-ids/:taxIdId': group('ledger.manage'),
  'GET /v1/periods': group('ledger.read'),
  'POST /v1/periods': group('ledger.manage'),
  'GET /v1/periods/:id': group('ledger.read'),
  'POST /v1/periods/:id/close': group('ledger.manage'),
  'POST /v1/periods/:id/lock': group('ledger.manage'),
  'PATCH /v1/periods/:id/notes': group('ledger.manage'),
  'GET /v1/source-records': group('ledger.read'),
  'GET /v1/source-records/:id': group('ledger.read'),
  'PATCH /v1/source-records/:id/notes': group('ledger.manage'),
  'POST /v1/source-records/manual': group('ledger.manage'),
  'GET /v1/tax-classes': group('ledger.read'),
  'POST /v1/tax-classes': group('ledger.manage'),
  'GET /v1/tax-classes/:id': group('ledger.read'),
  'PATCH /v1/tax-classes/:id': group('ledger.manage'),
  'POST /v1/tax-classes/:id/deactivate': group('ledger.manage'),
  'POST /v1/tax-classes/:id/reactivate': group('ledger.manage'),
  'GET /v1/transactions': group('ledger.read'),
  'POST /v1/transactions': group('ledger.manage'),
  'GET /v1/transactions/:id': group('ledger.read'),
  'POST /v1/transactions/:id/reverse': group('ledger.manage'),

  // A user who is a staff member logs in at the desk as themselves, with no PIN (ADR 0026,
  // decision 15). A till device's account does not hold it.
  [`POST ${U}/staff-sessions/mine`]: unit('staff.self'),

  // A venue's staff as a till or a desk needs them: names to choose from, and logging in
  // and out with a PIN.
  [`GET ${U}/staff-names`]: unit('staff.names'),
  // The venue's staff for its Employees screen, without the OIB (ADR 0026, decision 6 as amended).
  [`GET ${U}/staff`]: unit('staff.read'),
  [`GET ${U}/staff-sessions/current`]: unit('staff.identify'),
  [`POST ${U}/staff-sessions/end`]: unit('staff.identify'),
  [`POST ${U}/staff/:id/sessions`]: unit('staff.identify'),
  [`POST ${U}/staff/:id/verify-pin`]: unit('staff.identify'),

  // catalog: what a venue sells.
  [`GET ${U}/catalog/article-groups`]: unit('catalog.read'),
  [`POST ${U}/catalog/article-groups`]: unit('catalog.manage'),
  [`GET ${U}/catalog/article-groups/:id`]: unit('catalog.read'),
  [`PATCH ${U}/catalog/article-groups/:id`]: unit('catalog.manage'),
  [`POST ${U}/catalog/article-groups/:id/deactivate`]: unit('catalog.manage'),
  [`POST ${U}/catalog/article-groups/:id/reactivate`]: unit('catalog.manage'),
  [`GET ${U}/catalog/articles`]: unit('catalog.read'),
  [`POST ${U}/catalog/articles`]: unit('catalog.manage'),
  [`GET ${U}/catalog/articles/:id`]: unit('catalog.read'),
  [`PATCH ${U}/catalog/articles/:id`]: unit('catalog.manage'),
  [`POST ${U}/catalog/articles/:id/deactivate`]: unit('catalog.manage'),
  [`POST ${U}/catalog/articles/:id/reactivate`]: unit('catalog.manage'),

  // till. A register's work is one permission, its setup another; the venue's figures
  // are `figures.read`; the list of registers and one receipt by id are what a reception
  // needs to take a payment and show the invoice it made.
  [`GET ${U}/till/article-sales`]: unit('figures.read'),
  [`GET ${U}/till/cash-movements`]: unit('till.operate'),
  [`POST ${U}/till/cash-movements/:id/reverse`]: unit('till.operate'),
  [`GET ${U}/till/receipts`]: unit('till.operate'),
  [`POST ${U}/till/receipts`]: unit('till.operate'),
  [`GET ${U}/till/receipts/:id`]: unit('till.receipt.open'),
  [`POST ${U}/till/receipts/:id/cancel`]: unit('till.operate'),
  [`GET ${U}/till/registers`]: unit('till.registers'),
  [`POST ${U}/till/registers`]: unit('till.setup'),
  [`POST ${U}/till/registers/:id/cash-movements`]: unit('till.operate'),
  [`POST ${U}/till/registers/:id/deactivate`]: unit('till.setup'),
  [`POST ${U}/till/registers/:id/reactivate`]: unit('till.setup'),
  [`POST ${U}/till/registers/:id/shifts`]: unit('till.operate'),
  [`GET ${U}/till/registers/:id/shifts/current`]: unit('till.operate'),
  [`PUT ${U}/till/registers/:id/years/:year`]: unit('till.setup'),
  [`GET ${U}/till/settings`]: unit('till.operate'),
  [`PUT ${U}/till/settings`]: unit('till.setup'),
  [`GET ${U}/till/shifts`]: unit('till.operate'),
  [`GET ${U}/till/shifts/:id`]: unit('till.operate'),
  [`POST ${U}/till/shifts/:id/close`]: unit('till.operate'),
  [`GET ${U}/till/trading-day`]: unit('figures.read'),
  [`GET ${U}/till/sales`]: unit('figures.read'),

  // table-service.
  [`GET ${U}/table-service/areas`]: unit('tables.serve'),
  [`POST ${U}/table-service/areas`]: unit('tables.setup'),
  [`PATCH ${U}/table-service/areas/:id`]: unit('tables.setup'),
  [`POST ${U}/table-service/areas/:id/deactivate`]: unit('tables.setup'),
  [`POST ${U}/table-service/areas/:id/reactivate`]: unit('tables.setup'),
  [`GET ${U}/table-service/floor`]: unit('tables.serve'),
  [`GET ${U}/table-service/tables`]: unit('tables.serve'),
  [`POST ${U}/table-service/tables`]: unit('tables.setup'),
  [`PATCH ${U}/table-service/tables/:id`]: unit('tables.setup'),
  [`POST ${U}/table-service/tables/:id/deactivate`]: unit('tables.setup'),
  [`POST ${U}/table-service/tables/:id/reactivate`]: unit('tables.setup'),
  [`GET ${U}/table-service/tables/:id/tab`]: unit('tables.serve'),
  [`POST ${U}/table-service/tables/:id/tab/lines`]: unit('tables.serve'),
  [`POST ${U}/table-service/tables/:id/tab/removals`]: unit('tables.serve'),
  [`POST ${U}/table-service/tabs/:id/pay`]: unit('tables.serve'),

  // accommodation: what the venue lets and how a bill is worked out.
  [`GET ${U}/accommodation/bill-settings`]: unit('accommodation.setup'),
  [`PUT ${U}/accommodation/bill-settings`]: unit('accommodation.setup'),
  [`GET ${U}/accommodation/rate-plans`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/rate-plans`]: unit('accommodation.setup'),
  [`PATCH ${U}/accommodation/rate-plans/:id`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/rate-plans/:id/deactivate`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/rate-plans/:id/reactivate`]: unit('accommodation.setup'),
  [`GET ${U}/accommodation/room-types`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/room-types`]: unit('accommodation.setup'),
  [`PATCH ${U}/accommodation/room-types/:id`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/room-types/:id/deactivate`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/room-types/:id/reactivate`]: unit('accommodation.setup'),
  [`GET ${U}/accommodation/rooms`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/rooms`]: unit('accommodation.setup'),
  [`PATCH ${U}/accommodation/rooms/:id`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/rooms/:id/deactivate`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/rooms/:id/reactivate`]: unit('accommodation.setup'),

  // accommodation: reservations, the front desk, rooms with who is in them, bills. All of
  // it carries guests' names.
  [`GET ${U}/accommodation/booking-options`]: unit('reception.read'),
  [`GET ${U}/accommodation/front-desk`]: unit('reception.read'),
  // The hotel's Today: room revenue is in it, so it is asked as the figures are.
  [`GET ${U}/accommodation/today`]: unit('figures.read'),
  [`GET ${U}/accommodation/revenue`]: unit('figures.read'),
  [`GET ${U}/accommodation/reservations`]: unit('reception.read'),
  [`POST ${U}/accommodation/reservations`]: unit('reception.write'),
  [`GET ${U}/accommodation/reservations/:id`]: unit('reception.read'),
  [`PATCH ${U}/accommodation/reservations/:id`]: unit('reception.write'),
  [`GET ${U}/accommodation/reservations/:id/bill`]: unit('reception.read'),
  [`POST ${U}/accommodation/reservations/:id/bill/charges`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/bill/charges/:chargeId/remove`]:
    unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/bill/invoices/:invoiceId/cancel`]:
    unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/bill/pay`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/bill/split`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/cancel`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/check-in`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/check-out`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/confirm`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/dates`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/terms`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/no-show`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/room`]: unit('reception.write'),
  [`GET ${U}/accommodation/reservations/:id/room-choices`]: unit('reception.read'),
  [`GET ${U}/accommodation/room-board`]: unit('reception.read'),
  [`GET ${U}/accommodation/room-board/:id`]: unit('reception.read'),
  [`POST ${U}/accommodation/rooms/:id/housekeeping-status`]: unit('reception.write'),
  [`POST ${U}/accommodation/rooms/:id/out-of-order`]: unit('reception.write'),
  [`POST ${U}/accommodation/rooms/:id/return-to-service`]: unit('reception.write'),
  [`GET ${U}/accommodation/unpaid-stays`]: unit('reception.read'),

  // accommodation: the people of a stay, with what their documents say.
  [`GET ${U}/accommodation/guest-options`]: unit('reception.read'),
  [`GET ${U}/accommodation/reservations/:id/guests`]: unit('reception.read'),
  [`POST ${U}/accommodation/reservations/:id/guests`]: unit('reception.write'),
  [`PATCH ${U}/accommodation/reservations/:id/guests/:guestId`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/guests/:guestId/remove`]: unit('reception.write'),
  [`POST ${U}/accommodation/reservations/:id/guests/report`]: unit('reception.write'),
  [`GET ${U}/accommodation/stays-to-register`]: unit('reception.read'),

  // accommodation: the cleaning board. No guest's name is on it.
  [`GET ${U}/accommodation/housekeeping`]: unit('housekeeping.read'),
  [`POST ${U}/accommodation/housekeeping/tasks/:id/assign`]: unit('housekeeping.write'),
  [`POST ${U}/accommodation/housekeeping/tasks/:id/complete`]: unit('housekeeping.write'),
  [`POST ${U}/accommodation/housekeeping/tasks/:id/inspect`]: unit('housekeeping.write'),
  [`POST ${U}/accommodation/housekeeping/tasks/:id/start`]: unit('housekeeping.write'),
  [`GET ${U}/accommodation/housekeeping/mine`]: unit('housekeeping.mine'),
  [`POST ${U}/accommodation/housekeeping/mine/:id/start`]: unit('housekeeping.mine'),
  [`POST ${U}/accommodation/housekeeping/mine/:id/complete`]: unit('housekeeping.mine'),
  [`GET ${U}/accommodation/minibar/rooms`]: unit('minibar.record'),
  [`POST ${U}/accommodation/minibar/checks`]: unit('minibar.record'),
  [`GET ${U}/accommodation/reservations/:id/minibar`]: unit('reception.read'),
  [`GET ${U}/accommodation/minibar/items`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/minibar/items`]: unit('accommodation.setup'),
  [`PATCH ${U}/accommodation/minibar/items/:id`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/minibar/items/:id/deactivate`]: unit('accommodation.setup'),
  [`POST ${U}/accommodation/minibar/items/:id/reactivate`]: unit('accommodation.setup'),
  // Which rate applies is the books' matter: an owner's, not a manager's.
  [`PUT ${U}/accommodation/minibar/items/:id/tax-class`]: unit('ledger.manage'),
  // Lost and found: whoever finds a thing says so; the list, with the
  // stay it names, is the reception's and a manager's.
  [`POST ${U}/accommodation/found-items`]: unit('found-items.report'),
  [`GET ${U}/accommodation/found-items`]: unit('found-items.manage'),
  [`PATCH ${U}/accommodation/found-items/:id`]: unit('found-items.manage'),
  [`POST ${U}/accommodation/found-items/:id/close`]: unit('found-items.manage'),

  // tasks: work for a venue's departments (ADR 0028). The list and the steps on any task
  // are for those who hand work out; `mine` is for those who do it.
  [`GET ${U}/tasks/templates`]: unit('tasks.read'),
  [`POST ${U}/tasks/templates`]: unit('tasks.setup'),
  [`PATCH ${U}/tasks/templates/:id`]: unit('tasks.setup'),
  [`POST ${U}/tasks/templates/:id/deactivate`]: unit('tasks.setup'),
  [`POST ${U}/tasks/templates/:id/reactivate`]: unit('tasks.setup'),
  [`GET ${U}/tasks/tasks`]: unit('tasks.read'),
  [`POST ${U}/tasks/tasks`]: unit('tasks.write'),
  [`POST ${U}/tasks/faults`]: unit('faults.report'),
  [`GET ${U}/tasks/tasks/:id`]: unit('tasks.read'),
  [`POST ${U}/tasks/tasks/:id/assign`]: unit('tasks.write'),
  [`POST ${U}/tasks/tasks/:id/cancel`]: unit('tasks.write'),
  [`POST ${U}/tasks/tasks/:id/complete`]: unit('tasks.write'),
  [`POST ${U}/tasks/tasks/:id/reopen`]: unit('tasks.write'),
  [`POST ${U}/tasks/tasks/:id/start`]: unit('tasks.write'),
  [`GET ${U}/tasks/mine`]: unit('tasks.mine'),
  [`POST ${U}/tasks/mine/:id/complete`]: unit('tasks.mine'),
  [`POST ${U}/tasks/mine/:id/start`]: unit('tasks.mine'),
  // Cut by the caller's reach: their departments, or every department
  // with `handover.all` (`handoverReach` in access.ts).
  [`GET ${U}/tasks/handover`]: unit('handover.use'),
  [`POST ${U}/tasks/handover`]: unit('handover.use'),
  [`POST ${U}/tasks/handover/:id/acknowledge`]: unit('handover.use'),
};
