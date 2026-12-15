import { create } from 'zustand'

import { ApiError, apiGet, apiPost } from '../api/http'
import type { MeResponse, StaffNamesResponse, StartedStaffSessionResponse, TillRegistersResponse } from '../api/types'

import { ActionError, withSentences } from './errors'

/**
 * The reception's desk: who takes a payment, and at which register.
 *
 * A guest's invoice is a receipt of the till (ADR 0025), and a receipt names
 * the person who issued it. So before a payment is taken someone says who they
 * are, with the name and PIN they use at a till, or, when the signed-in
 * user is linked to a staff member, as that person without a PIN. The server
 * answers with a session token.
 *
 * **The token stays in this file.** It is kept in memory only, for one
 * property at a time, and is gone when the page is reloaded, when the
 * signed-in user changes, and when the server no longer accepts it. A screen
 * is told the person's name and nothing else. A PIN is sent once and kept
 * nowhere.
 */

const unitPath = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}`

/** Who is logged in at a property's desk. */
export interface DeskOperatorView {
  staffMemberId: string
  name: string
}

interface DeskState {
  /** By property. */
  operators: Record<string, { token: string; expiresAt: number; view: DeskOperatorView }>
}
const useDeskStore = create<DeskState>(() => ({ operators: {} }))

const forget = (unitId: string) =>
  useDeskStore.setState((state) => {
    const { [unitId]: _gone, ...rest } = state.operators
    return { operators: rest }
  })

/** Who is logged in at this property's desk, or null. Follows log-in, log-out and a session the server has ended. */
export const useDeskOperator = (unitId: string): DeskOperatorView | null => useDeskStore((state) => state.operators[unitId]?.view ?? null)

/** Log the person at the desk out of it. The next payment asks who takes it. */
export function logOutOfDesk(unitId: string): void {
  const token = useDeskStore.getState().operators[unitId]?.token
  forget(unitId)
  // The server is told, so the token is good for nothing. Whether it heard does not matter here.
  if (token) void apiPost(`${unitPath(unitId)}/staff-sessions/end`, {}, { headers: { 'x-staff-session': token } }).catch(() => undefined)
}

/** Everyone logged in at any desk is forgotten: the signed-in user has changed. */
export const forgetDeskOperators = (): void => useDeskStore.setState({ operators: {} })

/**
 * Everyone who works at the property, by name: who can take a payment. The
 * names and nothing else: whoever stands at a reception may not read staff
 * records, and does not need them to be asked for a PIN.
 */
export async function listDeskStaff(unitId: string): Promise<DeskOperatorView[]> {
  const answer = await apiGet<StaffNamesResponse>(`${unitPath(unitId)}/staff-names`)
  return answer.items.map((member) => ({ staffMemberId: member.id, name: member.name })).sort((a, b) => a.name.localeCompare(b.name))
}

const time = (iso: unknown): string => (typeof iso === 'string' ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'a few minutes')

/** What to say when the log-in is refused. The codes are org's (apps/api, routes/org/staff). */
const LOG_IN_REFUSALS = {
  wrong_pin: (answer: Record<string, unknown>) =>
    typeof answer.attemptsLeft === 'number' ? `That PIN is not right. ${answer.attemptsLeft === 1 ? 'One try is left' : `${answer.attemptsLeft} tries are left`} before a five-minute wait.` : 'That PIN is not right.',
  staff_pin_locked: (answer: Record<string, unknown>) => `Too many wrong PINs. Try again after ${time(answer.lockedUntil)}.`,
  staff_member_not_found: 'That person does not work at this property any more.',
  invalid_pin: 'A PIN is 4 to 8 digits.',
  invalid_body: 'A PIN is 4 to 8 digits.',
} as const

/** Say who is at the desk, with the PIN that person uses at a till. */
export async function logInAtDesk(unitId: string, staffMemberId: string, pin: string): Promise<DeskOperatorView> {
  const started = await withSentences(
    () => apiPost<StartedStaffSessionResponse>(`${unitPath(unitId)}/staff/${encodeURIComponent(staffMemberId)}/sessions`, { pin }),
    LOG_IN_REFUSALS,
  )
  return remember(unitId, started)
}

function remember(unitId: string, started: StartedStaffSessionResponse): DeskOperatorView {
  const view = { staffMemberId: started.staffMember.id, name: started.staffMember.name }
  useDeskStore.setState((state) => ({ operators: { ...state.operators, [unitId]: { token: started.token, expiresAt: new Date(started.expiresAt).getTime(), view } } }))
  return view
}

/** The staff member the signed-in user is linked to, or null: who they are at a desk without a PIN (GET /v1/me). */
export async function getMyStaffMember(): Promise<DeskOperatorView | null> {
  const me = await apiGet<MeResponse>('/v1/me')
  return me.staffMember ? { staffMemberId: me.staffMember.id, name: me.staffMember.name } : null
}

/** What to say when the log-in without a PIN is refused. The codes are org's and the access check's (apps/api). */
const OWN_LOG_IN_REFUSALS = {
  not_linked_to_staff: 'Your sign-in is no longer linked to a staff member. Choose your name and enter your PIN.',
  staff_member_not_found: 'You are not listed as working at this property. Choose a name and enter the PIN.',
  not_permitted: 'Your role does not take payments without a PIN. Choose your name and enter your PIN.',
} as const

/**
 * Say who is at the desk without a PIN: the signed-in user, as the staff
 * member their sign-in is linked to (ADR 0026, decision 15). The session is
 * the same as one started with a PIN.
 */
export async function logInAtDeskAsMe(unitId: string): Promise<DeskOperatorView> {
  const started = await withSentences(() => apiPost<StartedStaffSessionResponse>(`${unitPath(unitId)}/staff-sessions/mine`, {}), OWN_LOG_IN_REFUSALS)
  return remember(unitId, started)
}

/**
 * Runs a request as the person at the desk./**
 * Runs a request as the person at the desk. Without one, and when the server
 * says the log-in has ended, the person is asked again: the desk forgets who
 * was there and the screen shows the PIN field.
 */
export async function asDeskOperator<T>(unitId: string, request: (headers: { headers: Record<string, string> }) => Promise<T>): Promise<T> {
  const operator = useDeskStore.getState().operators[unitId]
  if (!operator || operator.expiresAt <= Date.now()) {
    forget(unitId)
    throw new ActionError('Say who takes the payment first: choose your name and enter your PIN.')
  }
  try {
    return await request({ headers: { 'x-staff-session': operator.token } })
  } catch (error) {
    if (error instanceof ApiError && error.code === 'staff_session_not_valid') {
      forget(unitId)
      throw new ActionError('The log-in at the desk has ended. Choose your name and enter your PIN again.')
    }
    throw error
  }
}

/** A register of the property a receipt can be issued at. */
export interface DeskRegisterView {
  id: string
  /** "Recepcija · POSL3/1": its name and the part of a receipt number that names it. */
  label: string
}

/** The registers of the property a receipt can be issued at now. A hotel's reception has one. */
export async function listDeskRegisters(unitId: string): Promise<DeskRegisterView[]> {
  const answer = await apiGet<TillRegistersResponse>(`${unitPath(unitId)}/till/registers`)
  return answer.registers
    .filter((register) => register.isActive && register.canSell)
    .map((register) => ({ id: register.id, label: `${register.cashRegister.name} · ${register.cashRegister.premisesCode}/${register.cashRegister.code}` }))
}
