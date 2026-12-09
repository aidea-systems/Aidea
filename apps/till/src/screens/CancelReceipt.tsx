import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { Problem } from '@/components/Problem'
import { ReasonEntry } from '@/components/ReasonEntry'
import { cancelReceipt, getPriceList } from '@/data/api'
import { describeProblem } from '@/data/errors'
import type { Receipt as ReceiptData } from '@/data/types'
import { Button } from '@/design/ui/button'
import { formatMoney } from '@/domain/amount'
import { type Ticket, ticketFromReceiptLines } from '@/domain/ticket'
import { formatDateTime } from '@/domain/time'
import type { DeviceStaff, DeviceVenue } from '@/state/device'
import { text } from '@/text'

import { ReceiptScreen } from './Receipt'

/**
 * Cancelling a receipt: say why, then confirm.
 *
 * Nothing is changed or deleted. The server issues a second receipt that
 * takes the first one back, in the name of whoever is logged in, and keeps
 * the reason for the owner to read. The request carries one id from the
 * moment this screen opens, so a second tap or a retry after a dropped
 * connection is still one cancellation.
 */
export function CancelReceipt({
  venue,
  staff,
  receipt,
  onCancelled,
  onKeep,
  onFailure,
}: {
  venue: DeviceVenue
  staff: DeviceStaff
  receipt: ReceiptData
  onCancelled: (cancellation: ReceiptData) => void
  onKeep: () => void
  /** Told about every failure, so the caller can react to a closed shift or a log-in that has ended. */
  onFailure: (error: unknown) => void
}) {
  const t = text.cancelReceipt
  const [reason, setReason] = useState('')
  const [clientRequestId] = useState(() => crypto.randomUUID())
  const cancel = useMutation({
    mutationFn: () => cancelReceipt(venue.id, receipt.id, reason.trim(), clientRequestId, staff.token),
    onSuccess: onCancelled,
    onError: onFailure,
  })

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <section className="mx-auto w-full max-w-xl space-y-5 rounded-lg border border-border bg-surface p-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t.title(receipt.receiptNumber)}</h1>
          <p className="text-base text-muted-foreground">{t.hint}</p>
        </div>

        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-lg bg-surface-muted px-4 py-3 text-base">
          <dt className="text-muted-foreground">{text.receipt.issued}</dt>
          <dd className="text-right tabular-nums">{formatDateTime(receipt.issuedAt)}</dd>
          <dt className="text-muted-foreground">{text.receipt.paidBy[receipt.paymentMethod]}</dt>
          <dd className="text-right text-lg font-semibold tabular-nums">{formatMoney(receipt.total, receipt.currency)}</dd>
        </dl>

        <ReasonEntry
          id="till-cancel-reason"
          label={t.reasonLabel}
          quickReasons={t.quickReasons}
          value={reason}
          onChange={(next) => {
            cancel.reset()
            setReason(next)
          }}
          disabled={cancel.isPending}
        />

        <Problem message={cancel.isError ? describeProblem(cancel.error) : null} />

        <div className="grid gap-2 sm:grid-cols-2">
          <Button variant="outline" className="h-14 text-lg" disabled={cancel.isPending} onClick={onKeep}>
            {t.keep}
          </Button>
          <Button variant="destructive" className="h-14 text-lg" disabled={reason.trim() === '' || cancel.isPending} onClick={() => cancel.mutate()}>
            {cancel.isPending ? t.sending : t.confirm}
          </Button>
        </div>
      </section>
    </div>
  )
}

/**
 * After a cancellation: the receipt that took the sale back, and the usual
 * next step. Most receipts are cancelled because they were rung up wrongly
 * (as cash when the guest paid by card), so the same articles can be put on a
 * new ticket in one tap and paid the right way.
 */
export function ReceiptCancelled({
  venue,
  cancellation,
  original,
  openPieces,
  onRingUpAgain,
  onBackToList,
  onBackToTill,
}: {
  venue: DeviceVenue
  cancellation: ReceiptData
  /** The sale that was cancelled. Its lines are what is rung up again. */
  original: ReceiptData
  /** How many pieces are on the ticket that is open now; ringing up again replaces it. */
  openPieces: number
  onRingUpAgain: (ticket: Ticket, leftOut: string[]) => void
  onBackToList: () => void
  onBackToTill: () => void
}) {
  const t = text.cancelReceipt
  const [nothingToRingUp, setNothingToRingUp] = useState(false)
  // The same price list the sale screen reads, so it is usually here already.
  const priceList = useQuery({ queryKey: ['price-list', venue.id], queryFn: () => getPriceList(venue.id), staleTime: 60_000 })

  const ringUpAgain = () => {
    if (!priceList.data) return
    const onSale = priceList.data.articles.map((article) => ({ id: article.id, name: article.name, unitPrice: article.price.amount }))
    const { ticket, leftOut } = ticketFromReceiptLines(crypto.randomUUID(), original.lines, onSale)
    if (ticket.lines.length === 0) {
      setNothingToRingUp(true)
      return
    }
    onRingUpAgain(ticket, leftOut)
  }

  return (
    <ReceiptScreen receipt={cancellation} heading={t.doneTitle}>
      <div className="space-y-2">
        <Button className="h-16 w-full text-xl" disabled={!priceList.data || nothingToRingUp} onClick={ringUpAgain}>
          {t.ringUpAgain}
        </Button>
        <p className="text-sm text-muted-foreground">{t.ringUpAgainHint}</p>
        {openPieces > 0 ? <p className="text-sm font-medium text-warn">{t.replacesTicket(text.sale.pieces(openPieces))}</p> : null}
        <Problem message={nothingToRingUp ? t.nothingToRingUp : priceList.isError ? describeProblem(priceList.error) : null} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="outline" className="h-14 text-lg" onClick={onBackToList}>
          {text.receipts.backToList}
        </Button>
        <Button variant="outline" className="h-14 text-lg" onClick={onBackToTill}>
          {text.receipts.backToTill}
        </Button>
      </div>
    </ReceiptScreen>
  )
}
