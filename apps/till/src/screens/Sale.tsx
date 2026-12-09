import { useMutation } from '@tanstack/react-query'
import { Banknote, CreditCard, Minus, Plus, X } from 'lucide-react'

import { ArticleGrid } from '@/components/ArticleGrid'
import { Problem } from '@/components/Problem'
import { issueReceipt } from '@/data/api'
import { describeProblem } from '@/data/errors'
import type { Article, PaymentMethod, Receipt } from '@/data/types'
import { Button } from '@/design/ui/button'
import { formatMoney } from '@/domain/amount'
import { addArticle, canPay, lineTotal, pieceCount, removeLine, setQuantity, type Ticket, ticketTotal, toSaleLines } from '@/domain/ticket'
import type { DeviceRegister, DeviceStaff, DeviceVenue } from '@/state/device'
import { text } from '@/text'

/**
 * Ringing up a sale: the venue's articles by group on the left, the ticket on
 * the right, and two ways to pay.
 *
 * The total on this screen is for the person at the till. What is charged is
 * decided by the server, which reads the prices itself; the receipt it returns
 * is the truth. If the connection drops while a sale is being sent, the same
 * ticket is sent again with the same id and the server answers with the one
 * receipt it issued.
 *
 * The ticket is the caller's, not this screen's: it has to survive a look at
 * the receipts or a cash movement in the middle of a sale, and "ring up
 * again" fills it from a cancelled receipt.
 */
export function Sale({
  venue,
  register,
  staff,
  ticket,
  notice,
  onTicketChange,
  onClear,
  onReceipt,
  onFailure,
}: {
  venue: DeviceVenue
  register: DeviceRegister
  staff: DeviceStaff
  ticket: Ticket
  /** Something the person should know about this ticket: what was left out when it was rung up again. */
  notice: string | null
  onTicketChange: (ticket: Ticket) => void
  /** Throw the ticket away and start a new one, with a new id. */
  onClear: () => void
  /** The sale went through. The caller starts the next ticket. */
  onReceipt: (receipt: Receipt) => void
  /** Told about every failure, so the caller can react to a closed shift or a log-in that has ended. */
  onFailure: (error: unknown) => void
}) {
  const t = text.sale
  const pay = useMutation({
    mutationFn: (paymentMethod: PaymentMethod) =>
      issueReceipt(
        venue.id,
        { tillRegisterId: register.id, paymentMethod, clientRequestId: ticket.clientRequestId, lines: toSaleLines(ticket) },
        staff.token,
      ),
    // Only now is the ticket finished; the caller gives the next sale a new id.
    onSuccess: onReceipt,
    // The ticket and its id stay as they are, so trying again is the same sale.
    onError: onFailure,
  })

  const change = (next: Ticket) => {
    pay.reset()
    onTicketChange(next)
  }
  const add = (article: Article) => change(addArticle(ticket, { id: article.id, name: article.name, unitPrice: article.price.amount }))

  const currency = register.currency
  const busy = pay.isPending

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_24rem] md:grid-rows-1">
      <ArticleGrid venue={venue} disabled={busy} onAdd={add} />

      <aside className="flex min-h-0 flex-col border-t border-border bg-surface md:border-t-0 md:border-l" aria-label={t.ticket}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {ticket.lines.length === 0 ? (
            <p className="px-4 py-8 text-center text-base text-muted-foreground">{t.emptyTicket}</p>
          ) : (
            <ul className="divide-y divide-border" data-slot="ticket-lines">
              {ticket.lines.map((line) => (
                <li key={line.id} className="flex items-center gap-2 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-lg font-medium text-foreground">{line.name}</p>
                    <p className="text-sm text-muted-foreground tabular-nums">
                      {line.quantity} × {formatMoney(line.unitPrice, currency)}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="icon-touch"
                    disabled={busy}
                    aria-label={t.fewer(line.name)}
                    onClick={() => change(setQuantity(ticket, line.id, line.quantity - 1))}
                  >
                    <Minus aria-hidden />
                  </Button>
                  <span className="w-8 text-center text-lg font-medium tabular-nums">{line.quantity}</span>
                  <Button
                    variant="outline"
                    size="icon-touch"
                    disabled={busy}
                    aria-label={t.more(line.name)}
                    onClick={() => change(setQuantity(ticket, line.id, line.quantity + 1))}
                  >
                    <Plus aria-hidden />
                  </Button>
                  <span className="w-20 text-right text-lg font-medium tabular-nums">{formatMoney(lineTotal(line), currency)}</span>
                  <Button variant="ghost" size="icon-touch" disabled={busy} aria-label={t.remove(line.name)} onClick={() => change(removeLine(ticket, line.id))}>
                    <X aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-3 border-t border-border p-3">
          {notice ? (
            <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm font-medium text-warn" data-slot="ticket-notice">
              {notice}
            </p>
          ) : null}
          <Problem message={pay.isError ? describeProblem(pay.error) : null} />
          <div className="flex items-baseline justify-between">
            <span className="text-base text-muted-foreground">
              {t.total} · {t.pieces(pieceCount(ticket))}
            </span>
            <span className="text-3xl font-semibold tabular-nums tracking-tight text-foreground" data-slot="ticket-total">
              {formatMoney(ticketTotal(ticket), currency)}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button className="h-16 text-xl" disabled={!canPay(ticket) || busy} onClick={() => pay.mutate('cash')}>
              <Banknote className="size-6" aria-hidden />
              {t.payCash}
            </Button>
            <Button className="h-16 text-xl" disabled={!canPay(ticket) || busy} onClick={() => pay.mutate('card')}>
              <CreditCard className="size-6" aria-hidden />
              {t.payCard}
            </Button>
          </div>
          {busy ? (
            <p className="text-center text-sm text-muted-foreground">{t.sending}</p>
          ) : (
            <Button
              variant="ghost"
              className="h-11 w-full text-base"
              disabled={ticket.lines.length === 0}
              onClick={() => {
                pay.reset()
                onClear()
              }}
            >
              {t.clear}
            </Button>
          )}
        </div>
      </aside>
    </div>
  )
}
