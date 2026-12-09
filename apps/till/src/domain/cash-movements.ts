/**
 * Cash put into or taken out of a drawer without a sale, as the till's
 * screens need it. Pure functions; amounts are whole minor units (cents).
 */

export type CashMovementKind = 'to_safe' | 'from_safe' | 'paid_out'

/** The three kinds, in the order the screen offers them. */
export const MOVEMENT_KINDS: readonly CashMovementKind[] = ['to_safe', 'from_safe', 'paid_out']

/** The longest description or reason the server takes. */
export const MOVEMENT_TEXT_MAX = 500

/**
 * What a movement does to the cash in the drawer: cash brought from the safe
 * adds to it, cash taken to the safe or paid out takes from it. The server
 * works out what a drawer should hold the same way.
 */
export const drawerEffect = (kind: CashMovementKind, amount: number): number => (kind === 'from_safe' ? amount : -amount)

/**
 * Can this be recorded? An amount above zero, and for a payout what it was
 * for: the server refuses a payout without a description.
 */
export const canRecord = (movement: { kind: CashMovementKind; amount: number; description: string }): boolean =>
  Number.isInteger(movement.amount) && movement.amount > 0 && (movement.kind !== 'paid_out' || movement.description.trim() !== '')

/**
 * Can the venue record this kind at all? Cash to and from the safe needs the
 * safe's ledger account in the till's settings, a payout the account for
 * payouts. `null` is a till with no settings; `undefined` is "not known yet",
 * and then nothing is ruled out: the server decides.
 */
export function kindIsSetUp(kind: CashMovementKind, settings: { safeAccountId: string | null; paidOutAccountId: string | null } | null | undefined): boolean {
  if (settings === undefined) return true
  if (settings === null) return false
  return kind === 'paid_out' ? settings.paidOutAccountId !== null : settings.safeAccountId !== null
}

interface MovementRecord {
  id: string
  occurredAt: string
  by: { name: string }
  reversesMovementId: string | null
  reversalReason: string | null
}

/** A movement as a line on the screen: itself, and whether it was taken back. */
export interface MovementLine<Movement> {
  movement: Movement
  /** Set when the movement was taken back: why, when and by whom. It then no longer counts. */
  takenBack: { reason: string; at: string; by: string } | null
}

/**
 * The server keeps a movement and the record that takes it back as two rows.
 * A person thinks of one movement that was taken back, so the two are shown
 * as one line. Newest first.
 */
export function foldMovements<Movement extends MovementRecord>(records: readonly Movement[]): MovementLine<Movement>[] {
  const reversals = new Map<string, Movement>()
  for (const record of records) {
    if (record.reversesMovementId !== null) reversals.set(record.reversesMovementId, record)
  }
  return records
    .filter((record) => record.reversesMovementId === null)
    .map((movement) => {
      const reversal = reversals.get(movement.id)
      return {
        movement,
        takenBack: reversal ? { reason: reversal.reversalReason ?? '', at: reversal.occurredAt, by: reversal.by.name } : null,
      }
    })
    .sort((a, b) => b.movement.occurredAt.localeCompare(a.movement.occurredAt) || b.movement.id.localeCompare(a.movement.id))
}
