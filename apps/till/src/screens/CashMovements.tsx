import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'

import { CashEntry } from '@/components/CashEntry'
import { Problem } from '@/components/Problem'
import { ReasonEntry } from '@/components/ReasonEntry'
import { getTillSettings, listShiftCashMovements, recordCashMovement, reverseCashMovement } from '@/data/api'
import { describeProblem } from '@/data/errors'
import type { CashMovement, Shift } from '@/data/types'
import { EmptyState } from '@/design/patterns/EmptyState'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Skeleton } from '@/design/ui/skeleton'
import { Textarea } from '@/design/ui/textarea'
import { formatSignedMoney } from '@/domain/amount'
import { canRecord, type CashMovementKind, drawerEffect, foldMovements, kindIsSetUp, MOVEMENT_KINDS, MOVEMENT_TEXT_MAX, type MovementLine } from '@/domain/cash-movements'
import { formatTime } from '@/domain/time'
import type { DeviceRegister, DeviceStaff, DeviceVenue } from '@/state/device'
import { text } from '@/text'

interface Form {
  kind: CashMovementKind | null
  amount: number
  description: string
  /**
   * The id this movement is sent with. It stays through every attempt to send
   * the same thing, so a retry after a dropped connection records it once.
   * Changing what is entered makes it a different movement with a new id.
   */
  clientRequestId: string
}

const emptyForm = (): Form => ({ kind: null, amount: 0, description: '', clientRequestId: crypto.randomUUID() })

/**
 * Cash put into or taken out of the drawer without a sale: to the safe, from
 * the safe, or paid for something. Each is recorded with who did it and is
 * booked by the server; the drawer's expected cash follows.
 *
 * The wording of the three choices matters. A payout counts as a cost of the
 * venue in the owner's overview, and cash to the safe does not, so cash the
 * owner takes for himself belongs under "to the safe". The hints say so.
 *
 * Nothing recorded here is edited. A wrong movement is taken back, with a
 * reason, and only while its shift is open.
 */
export function CashMovements({
  venue,
  register,
  staff,
  shift,
  onChanged,
  onBack,
  onFailure,
}: {
  venue: DeviceVenue
  register: DeviceRegister
  staff: DeviceStaff
  shift: Shift
  /** Something was recorded or taken back: what the drawer should hold has changed. */
  onChanged: () => void
  onBack: () => void
  /** Told about every failure, so the caller can react to a closed shift or a log-in that has ended. */
  onFailure: (error: unknown) => void
}) {
  const t = text.cash
  const queryClient = useQueryClient()
  const [form, setForm] = useState<Form>(emptyForm)

  const settings = useQuery({ queryKey: ['till-settings', venue.id], queryFn: () => getTillSettings(venue.id), staleTime: 60_000 })
  const movementsKey = ['cash-movements', venue.id, shift.id] as const
  // Not kept once the screen is left: opened again, it shows what the server has now or that it is loading.
  const movements = useQuery({ queryKey: movementsKey, queryFn: () => listShiftCashMovements(venue.id, shift.id), gcTime: 0 })
  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: movementsKey })
    onChanged()
  }

  const record = useMutation({
    mutationFn: (entered: Form & { kind: CashMovementKind }) =>
      recordCashMovement(
        venue.id,
        register.id,
        { kind: entered.kind, amount: entered.amount, description: entered.description.trim() || null, clientRequestId: entered.clientRequestId },
        staff.token,
      ),
    onSuccess: () => {
      setForm(emptyForm())
      changed()
    },
    onError: (error) => {
      // The request may have reached the server before the connection dropped. The list says.
      void queryClient.invalidateQueries({ queryKey: movementsKey })
      onFailure(error)
    },
  })

  const edit = (patch: Partial<Pick<Form, 'kind' | 'amount' | 'description'>>) => {
    record.reset()
    setForm((current) => ({ ...current, ...patch, clientRequestId: crypto.randomUUID() }))
  }
  const busy = record.isPending
  const kind = form.kind
  const ready = kind !== null && canRecord({ kind, amount: form.amount, description: form.description })

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <div className="mx-auto w-full max-w-4xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t.title}</h1>
            <p className="text-base text-muted-foreground">{t.hint}</p>
          </div>
          <Button variant="outline" size="touch" onClick={onBack}>
            <ArrowLeft aria-hidden />
            {t.backToTill}
          </Button>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <section className="space-y-3 rounded-lg border border-border bg-surface p-5">
            <div className="space-y-2" role="radiogroup" aria-label={t.title}>
              {MOVEMENT_KINDS.map((option) => {
                const setUp = kindIsSetUp(option, settings.data)
                const chosen = kind === option
                return (
                  <Button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={chosen}
                    variant={chosen ? 'default' : 'outline'}
                    className="h-auto min-h-16 w-full flex-col items-start gap-0.5 px-4 py-2.5 text-left whitespace-normal"
                    disabled={busy || !setUp}
                    onClick={() => edit({ kind: option })}
                    data-slot="movement-kind"
                    data-kind={option}
                  >
                    <span className="text-lg font-medium">{t.kinds[option].label}</span>
                    <span className={`text-sm font-normal ${chosen ? 'text-primary-foreground/90' : 'text-muted-foreground'}`}>
                      {setUp ? t.kinds[option].hint : t.notSetUp}
                    </span>
                  </Button>
                )
              })}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="till-movement-description">{kind === 'paid_out' ? t.whatFor : t.note}</Label>
              <Textarea
                id="till-movement-description"
                className="min-h-20 text-lg"
                maxLength={MOVEMENT_TEXT_MAX}
                value={form.description}
                onChange={(event) => edit({ description: event.target.value })}
                disabled={busy}
              />
            </div>
          </section>

          <section className="space-y-3 rounded-lg border border-border bg-surface p-5">
            <CashEntry label={t.amount} amount={form.amount} currency={shift.currency} onChange={(amount) => edit({ amount })} disabled={busy} />
            <Problem message={record.isError ? describeProblem(record.error) : null} />
            <Button
              className="h-14 w-full text-lg"
              disabled={!ready || busy}
              onClick={() => {
                if (kind !== null) record.mutate({ ...form, kind })
              }}
            >
              {busy ? t.sending : t.record}
            </Button>
          </section>
        </div>

        <section className="space-y-3 rounded-lg border border-border bg-surface p-5">
          <h2 className="text-lg font-semibold text-foreground">{t.listTitle}</h2>
          {movements.isPending ? (
            <Skeleton className="h-16 w-full" />
          ) : movements.isError ? (
            <div className="space-y-3">
              <Problem message={describeProblem(movements.error)} />
              <Button variant="outline" size="touch" onClick={() => void movements.refetch()}>
                {text.retry}
              </Button>
            </div>
          ) : movements.data.length === 0 ? (
            <EmptyState size="sm" title={t.none} />
          ) : (
            <ul className="divide-y divide-border" data-slot="movement-list">
              {foldMovements(movements.data).map((line) => (
                <MovementRow key={line.movement.id} venue={venue} staff={staff} line={line} onTakenBack={changed} onFailure={onFailure} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}

/** One movement of the shift. One that stands can be taken back; one that was says why. */
function MovementRow({
  venue,
  staff,
  line,
  onTakenBack,
  onFailure,
}: {
  venue: DeviceVenue
  staff: DeviceStaff
  line: MovementLine<CashMovement>
  onTakenBack: () => void
  onFailure: (error: unknown) => void
}) {
  const t = text.cash
  const { movement, takenBack } = line
  const [asking, setAsking] = useState(false)

  return (
    <li className="space-y-3 py-3" data-slot="movement" data-kind={movement.kind} data-taken-back={takenBack ? 'yes' : 'no'}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-lg font-medium text-foreground">{t.kinds[movement.kind].label}</p>
          <p className="text-sm text-muted-foreground">
            {t.by(movement.by.name, formatTime(movement.occurredAt))}
            {movement.description ? ` · ${movement.description}` : ''}
          </p>
          {takenBack ? <p className="text-sm font-medium text-bad">{t.takenBack(takenBack.reason)}</p> : null}
        </div>
        <span className={`text-lg font-medium tabular-nums ${takenBack ? 'text-muted-foreground line-through' : ''}`} data-slot="movement-amount">
          {formatSignedMoney(drawerEffect(movement.kind, movement.amount), movement.currency)}
        </span>
        {takenBack || asking ? null : (
          <Button variant="outline" size="touch" onClick={() => setAsking(true)}>
            {t.takeBack}
          </Button>
        )}
      </div>
      {asking && !takenBack ? (
        <TakeBack
          venue={venue}
          staff={staff}
          movement={movement}
          onKeep={() => setAsking(false)}
          onTakenBack={() => {
            setAsking(false)
            onTakenBack()
          }}
          onFailure={onFailure}
        />
      ) : null}
    </li>
  )
}

/** Asks why a movement is taken back, then does it. One request id from the moment it opens, as for a cancelled receipt. */
function TakeBack({
  venue,
  staff,
  movement,
  onKeep,
  onTakenBack,
  onFailure,
}: {
  venue: DeviceVenue
  staff: DeviceStaff
  movement: CashMovement
  onKeep: () => void
  onTakenBack: () => void
  onFailure: (error: unknown) => void
}) {
  const t = text.cash
  const [reason, setReason] = useState('')
  const [clientRequestId] = useState(() => crypto.randomUUID())
  const reverse = useMutation({
    mutationFn: () => reverseCashMovement(venue.id, movement.id, reason.trim(), clientRequestId, staff.token),
    onSuccess: onTakenBack,
    onError: onFailure,
  })

  return (
    <div className="space-y-3 rounded-lg bg-surface-muted p-3">
      <ReasonEntry
        id={`till-take-back-${movement.id}`}
        label={t.takeBackTitle}
        quickReasons={t.takeBackReasons}
        value={reason}
        onChange={(next) => {
          reverse.reset()
          setReason(next)
        }}
        disabled={reverse.isPending}
      />
      <Problem message={reverse.isError ? describeProblem(reverse.error) : null} />
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="outline" className="h-12 text-base" disabled={reverse.isPending} onClick={onKeep}>
          {t.keep}
        </Button>
        <Button variant="destructive" className="h-12 text-base" disabled={reason.trim() === '' || reverse.isPending} onClick={() => reverse.mutate()}>
          {reverse.isPending ? text.loading : t.confirmTakeBack}
        </Button>
      </div>
    </div>
  )
}
