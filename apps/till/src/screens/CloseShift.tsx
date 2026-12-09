import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { CashEntry } from '@/components/CashEntry'
import { Problem } from '@/components/Problem'
import { closeShift } from '@/data/api'
import { describeProblem, differenceOf } from '@/data/errors'
import type { Shift } from '@/data/types'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Textarea } from '@/design/ui/textarea'
import { formatMoney, formatSignedMoney } from '@/domain/amount'
import { drawerEffect, MOVEMENT_KINDS } from '@/domain/cash-movements'
import { formatTime } from '@/domain/time'
import type { DeviceStaff, DeviceVenue } from '@/state/device'
import { text } from '@/text'

const NOTE_MAX = 500

/**
 * What a shift added up to: receipts, the two ways of paying, who sold, and
 * the cash that moved without a sale, shown as it changed what the drawer
 * holds (a movement that was taken back is not in these figures).
 */
export function ShiftFigures({ shift }: { shift: Shift }) {
  const t = text.shift
  const money = (amount: number) => formatMoney(amount, shift.currency)
  const paid = (method: 'cash' | 'card') => shift.totals.byPaymentMethod.find((entry) => entry.paymentMethod === method)?.total ?? 0
  const moved = MOVEMENT_KINDS.flatMap((kind) => {
    const entry = shift.totals.cashMovements.find((candidate) => candidate.kind === kind)
    return entry && entry.count > 0 ? [{ kind, effect: drawerEffect(kind, entry.total) }] : []
  })
  return (
    <div className="space-y-3" data-slot="shift-figures">
      <p className="text-sm text-muted-foreground">{t.openedBy(shift.openedBy.name, formatTime(shift.openedAt))}</p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-base">
        <dt className="text-muted-foreground">{t.sales}</dt>
        <dd className="text-right tabular-nums">{shift.totals.saleCount}</dd>
        <dt className="text-muted-foreground">{t.cancellations}</dt>
        <dd className="text-right tabular-nums">{shift.totals.cancellationCount}</dd>
        <dt className="text-muted-foreground">{t.cash}</dt>
        <dd className="text-right tabular-nums">{money(paid('cash'))}</dd>
        <dt className="text-muted-foreground">{t.card}</dt>
        <dd className="text-right tabular-nums">{money(paid('card'))}</dd>
        <dt className="font-semibold">{t.total}</dt>
        <dd className="text-right font-semibold tabular-nums">{money(shift.totals.total)}</dd>
      </dl>
      {moved.length > 0 ? (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-3 text-base" data-slot="shift-movements">
          {moved.map((entry) => (
            <div key={entry.kind} className="contents">
              <dt className="text-muted-foreground">{t.movements[entry.kind]}</dt>
              <dd className="text-right tabular-nums">{formatSignedMoney(entry.effect, shift.currency)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {shift.totals.byStaffMember.length > 1 ? (
        <div>
          <p className="text-sm text-muted-foreground">{t.perPerson}</p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-base">
            {shift.totals.byStaffMember.map((person) => (
              <div key={person.staffMemberId} className="contents">
                <dt>{person.name}</dt>
                <dd className="text-right tabular-nums">{money(person.total)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Counting the drawer out. The person enters what they counted. When that is
 * not what the drawer should hold, the server refuses the close until a note
 * says why, and tells both amounts; the note is asked for here, or the count
 * is made again.
 */
export function CloseShift({
  venue,
  staff,
  shift,
  openTables,
  onClosed,
  onCancel,
  onFailure,
}: {
  venue: DeviceVenue
  staff: DeviceStaff
  shift: Shift
  /** How many tables are being served. They do not stop the shift from closing; the person is told. */
  openTables: number
  onClosed: (closed: Shift) => void
  onCancel: () => void
  /** Told about every failure, so the caller can react to a log-in that has ended. */
  onFailure: (error: unknown) => void
}) {
  const t = text.shift
  const [counted, setCounted] = useState(0)
  const [note, setNote] = useState('')
  const close = useMutation({
    mutationFn: (withNote: string | null) => closeShift(venue.id, shift.id, counted, withNote, staff.token),
    onSuccess: onClosed,
    onError: (error) => {
      // A count that differs is not a failure: it is a question, asked below.
      if (differenceOf(error) === null) onFailure(error)
    },
  })

  const difference = close.isError ? differenceOf(close.error) : null
  const money = (amount: number) => formatMoney(amount, shift.currency)
  const trimmed = note.trim()

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <div className="mx-auto grid w-full max-w-4xl gap-4 md:grid-cols-2">
        <section className="space-y-4 rounded-lg border border-border bg-surface p-5">
          <h1 className="text-2xl font-semibold tracking-tight">{t.closeTitle}</h1>
          <ShiftFigures shift={shift} />
        </section>

        <section className="space-y-4 rounded-lg border border-border bg-surface p-5">
          {difference ? (
            <>
              <Problem message={t.noteNeeded(money(difference.expectedCash), money(difference.countedCash))} />
              <div className="space-y-1.5">
                <Label htmlFor="till-close-note">{t.noteLabel}</Label>
                <Textarea
                  id="till-close-note"
                  className="min-h-28 text-lg"
                  maxLength={NOTE_MAX}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  autoFocus
                />
              </div>
              <Button className="h-14 w-full text-lg" disabled={trimmed === '' || close.isPending} onClick={() => close.mutate(trimmed)}>
                {close.isPending ? text.loading : t.close}
              </Button>
              <Button
                variant="outline"
                className="h-12 w-full text-base"
                disabled={close.isPending}
                onClick={() => {
                  // Counting again starts from nothing: a new amount typed after the old one would be read as one long number.
                  close.reset()
                  setNote('')
                  setCounted(0)
                }}
              >
                {t.recount}
              </Button>
            </>
          ) : (
            <>
              <p className="text-base text-muted-foreground">{t.closeHint}</p>
              {openTables > 0 ? (
                <p className="rounded-lg bg-warn-soft px-3 py-2 text-base font-medium text-warn" data-slot="open-tables-note">
                  {t.openTables(openTables)}
                </p>
              ) : null}
              <CashEntry label={t.counted} amount={counted} currency={shift.currency} onChange={setCounted} disabled={close.isPending} />
              <Problem message={close.isError ? describeProblem(close.error) : null} />
              <Button className="h-14 w-full text-lg" disabled={close.isPending} onClick={() => close.mutate(null)}>
                {close.isPending ? text.loading : t.close}
              </Button>
              <Button variant="ghost" className="h-12 w-full text-base" disabled={close.isPending} onClick={onCancel}>
                {text.cancel}
              </Button>
            </>
          )}
        </section>
      </div>
    </div>
  )
}

/** After the close: what was expected, what was counted, and the difference. */
export function ShiftClosed({ shift, onStartNext, onLogOut }: { shift: Shift; onStartNext: () => void; onLogOut: () => void }) {
  const t = text.shift
  const closing = shift.closing
  const money = (amount: number) => formatMoney(amount, shift.currency)
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <div className="mx-auto w-full max-w-md space-y-4">
        <section className="space-y-4 rounded-lg border border-border bg-surface p-5" data-slot="shift-closed">
          <h1 className="text-2xl font-semibold tracking-tight">{t.closedTitle}</h1>
          <ShiftFigures shift={shift} />
          {closing ? (
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-3 text-base">
              <dt className="text-muted-foreground">{t.expected}</dt>
              <dd className="text-right tabular-nums">{money(closing.expectedCash)}</dd>
              <dt className="text-muted-foreground">{t.counted}</dt>
              <dd className="text-right tabular-nums">{money(closing.countedCash)}</dd>
              <dt className="font-semibold">{t.difference}</dt>
              <dd className={`text-right font-semibold tabular-nums ${closing.difference === 0 ? 'text-good' : 'text-bad'}`} data-slot="shift-difference">
                {closing.difference === 0 ? t.noDifference : money(closing.difference)}
              </dd>
              {closing.note ? <dd className="col-span-2 text-sm text-muted-foreground">{closing.note}</dd> : null}
            </dl>
          ) : null}
        </section>
        <Button className="h-14 w-full text-lg" onClick={onStartNext}>
          {t.startNext}
        </Button>
        <Button variant="outline" className="h-14 w-full text-lg" onClick={onLogOut}>
          {text.menu.logOut}
        </Button>
      </div>
    </div>
  )
}
