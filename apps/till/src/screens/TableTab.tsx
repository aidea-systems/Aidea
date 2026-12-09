import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Banknote, CreditCard, Minus, Plus, X } from 'lucide-react'
import { useState } from 'react'

import { ArticleGrid } from '@/components/ArticleGrid'
import { Problem } from '@/components/Problem'
import { ReasonEntry } from '@/components/ReasonEntry'
import { addToTab, getTableTab, payTab, removeFromTab } from '@/data/api'
import { describeProblem, isTabStale } from '@/data/errors'
import type { Article, PaymentMethod, Receipt, Tab, TabItem } from '@/data/types'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { formatMoney } from '@/domain/amount'
import { formatTotals, isOpen, MAX_ROUND_QUANTITY } from '@/domain/tabs'
import { addArticle, emptyTicket, lineTotal, pieceCount, removeLine, setQuantity, type Ticket, ticketTotal, toSaleLines } from '@/domain/ticket'
import { formatTime } from '@/domain/time'
import type { DeviceRegister, DeviceStaff, DeviceVenue } from '@/state/device'
import { text } from '@/text'

/** The longest reason the server takes for taking something off a table. */
const REMOVAL_REASON_MAX = 200

const newRound = (): Ticket => emptyTicket(crypto.randomUUID())

/**
 * One table: what is on it, a new round being put together, and taking the
 * payment.
 *
 * What is on the table is the server's: it is read when this screen opens and
 * replaced by the server's answer after every change. The amounts beside it
 * are today's prices as the server worked them out; this screen adds none up.
 *
 * A round is put together here, like a ticket, and sent with one tap. Until
 * then it is only on this tablet, so the table cannot be left or charged with
 * a round still waiting: it is either put on the table or thrown away.
 *
 * Taking something off after it was put on needs a reason, and the server
 * keeps it with the name of whoever did it. Nothing is deleted.
 *
 * Paying names the version of the tab that is on screen. If a colleague put
 * something on from another tablet in the meantime, the server refuses, and
 * the table is read again before anything else: the guest is not charged a
 * total they were not told.
 */
export function TableTab({
  venue,
  register,
  staff,
  table,
  onReceipt,
  onBack,
  onFailure,
}: {
  venue: DeviceVenue
  register: DeviceRegister
  staff: DeviceStaff
  table: { id: string; label: string; areaName: string }
  /** The table paid. The caller shows the receipt. */
  onReceipt: (receipt: Receipt) => void
  onBack: () => void
  /** Told about every failure, so the caller can react to a closed shift or a log-in that has ended. */
  onFailure: (error: unknown) => void
}) {
  const t = text.tab
  const queryClient = useQueryClient()
  const [round, setRound] = useState<Ticket>(newRound)
  const [removing, setRemoving] = useState<TabItem | null>(null)

  const tabKey = ['table-tab', venue.id, table.id] as const
  // Nothing kept: every opening of a table starts from the server.
  const tabQuery = useQuery({ queryKey: tabKey, queryFn: () => getTableTab(venue.id, table.id), gcTime: 0 })
  const tab = isOpen(tabQuery.data) ? tabQuery.data : null
  /** The server's answer to a change is what is on the table now. A tab that was just emptied means a free table. */
  const show = (next: Tab) => queryClient.setQueryData(tabKey, isOpen(next) ? next : null)
  const failed = (error: unknown) => {
    // The table is not as this tablet showed it: read it again before anything else.
    if (isTabStale(error)) void tabQuery.refetch()
    onFailure(error)
  }

  const send = useMutation({
    mutationFn: () => addToTab(venue.id, table.id, { clientRequestId: round.clientRequestId, lines: toSaleLines(round) }, staff.token),
    onSuccess: (next) => {
      show(next)
      // Only now is the round finished; the next one gets a new id.
      setRound(newRound())
    },
    // The round and its id stay as they are, so trying again is the same round.
    onError: failed,
  })

  // One id for the payment of the tab as it is on screen. A retry after a
  // dropped connection is the same payment; a tab that has changed is a new one.
  const [payment, setPayment] = useState<{ tabId: string; version: number; clientRequestId: string } | null>(null)
  const pay = useMutation({
    mutationFn: (paymentMethod: PaymentMethod) => {
      if (tab === null) throw new Error('nothing to pay')
      const request =
        payment !== null && payment.tabId === tab.id && payment.version === tab.version
          ? payment
          : { tabId: tab.id, version: tab.version, clientRequestId: crypto.randomUUID() }
      setPayment(request)
      return payTab(venue.id, tab.id, { version: tab.version, tillRegisterId: register.id, paymentMethod, clientRequestId: request.clientRequestId }, staff.token)
    },
    onSuccess: onReceipt,
    onError: failed,
  })

  const changeRound = (next: Ticket) => {
    send.reset()
    pay.reset()
    setRound(next)
  }
  const add = (article: Article) => {
    const already = round.lines.find((line) => line.id === article.id)?.quantity ?? 0
    if (already >= MAX_ROUND_QUANTITY) return
    changeRound(addArticle(round, { id: article.id, name: article.name, unitPrice: article.price.amount }))
  }

  const currency = register.currency
  const busy = send.isPending || pay.isPending
  const roundWaiting = round.lines.length > 0
  const problem = send.isError ? describeProblem(send.error) : pay.isError ? describeProblem(pay.error) : null

  if (removing !== null) {
    return (
      <TakeOff
        venue={venue}
        staff={staff}
        tableId={table.id}
        item={removing}
        onDone={(next) => {
          show(next)
          pay.reset()
          setRemoving(null)
        }}
        onKeep={() => setRemoving(null)}
        onFailure={(error) => {
          failed(error)
          if (isTabStale(error)) setRemoving(null)
        }}
      />
    )
  }

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_24rem] md:grid-rows-1">
      <ArticleGrid venue={venue} disabled={busy} onAdd={add} />

      <aside className="flex min-h-0 flex-col border-t border-border bg-surface md:border-t-0 md:border-l" aria-label={t.title(table.label, table.areaName)}>
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold tracking-tight text-foreground" data-slot="table-title">
              {t.title(table.label, table.areaName)}
            </h1>
            {tab ? <p className="truncate text-sm text-muted-foreground">{t.openedBy(tab.openedBy.name, formatTime(tab.openedAt))}</p> : null}
          </div>
          <Button variant="outline" size="touch" disabled={busy || roundWaiting} onClick={onBack}>
            <ArrowLeft aria-hidden />
            {text.menu.tables}
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {tabQuery.isPending ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : tabQuery.isError ? (
            <div className="space-y-3 p-3">
              <Problem message={describeProblem(tabQuery.error)} />
              <Button variant="outline" size="touch" onClick={() => void tabQuery.refetch()}>
                {text.retry}
              </Button>
            </div>
          ) : (
            <>
              <section aria-label={t.onTable} data-slot="on-table">
                <h2 className="px-3 pt-3 text-sm font-semibold text-muted-foreground">{t.onTable}</h2>
                {tab === null ? (
                  <p className="px-3 py-4 text-base text-muted-foreground">{t.freeTable}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {tab.items.map((item) => (
                      <li key={item.articleId} className="flex items-center gap-2 px-3 py-2.5" data-slot="tab-item">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-lg font-medium text-foreground">{item.articleName}</p>
                          <p className="text-sm text-muted-foreground tabular-nums">
                            {item.quantity} × {formatMoney(item.unitPrice, item.currency)}
                          </p>
                          {item.onSale ? null : <p className="text-sm font-medium text-warn">{t.offSale}</p>}
                        </div>
                        <span className="w-20 text-right text-lg font-medium tabular-nums">{formatMoney(item.lineTotal, item.currency)}</span>
                        <Button variant="ghost" size="icon-touch" disabled={busy} aria-label={t.takeOff(item.articleName)} onClick={() => setRemoving(item)}>
                          <X aria-hidden />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {roundWaiting ? (
                <section className="mt-2 border-t border-border bg-surface-muted" aria-label={t.round} data-slot="round">
                  <h2 className="px-3 pt-3 text-sm font-semibold text-muted-foreground">
                    {t.round} · {text.sale.pieces(pieceCount(round))} · {formatMoney(ticketTotal(round), currency)}
                  </h2>
                  <ul className="divide-y divide-border">
                    {round.lines.map((line) => (
                      <li key={line.id} className="flex items-center gap-2 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-lg font-medium text-foreground">{line.name}</p>
                          <p className="text-sm text-muted-foreground tabular-nums">{formatMoney(lineTotal(line), currency)}</p>
                        </div>
                        <Button
                          variant="outline"
                          size="icon-touch"
                          disabled={busy}
                          aria-label={text.sale.fewer(line.name)}
                          onClick={() => changeRound(setQuantity(round, line.id, line.quantity - 1))}
                        >
                          <Minus aria-hidden />
                        </Button>
                        <span className="w-8 text-center text-lg font-medium tabular-nums">{line.quantity}</span>
                        <Button
                          variant="outline"
                          size="icon-touch"
                          disabled={busy || line.quantity >= MAX_ROUND_QUANTITY}
                          aria-label={text.sale.more(line.name)}
                          onClick={() => changeRound(setQuantity(round, line.id, line.quantity + 1))}
                        >
                          <Plus aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-touch"
                          disabled={busy}
                          aria-label={text.sale.remove(line.name)}
                          onClick={() => changeRound(removeLine(round, line.id))}
                        >
                          <X aria-hidden />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          )}
        </div>

        <div className="space-y-3 border-t border-border p-3">
          <Problem message={problem} />
          <div className="flex items-baseline justify-between">
            <span className="text-base text-muted-foreground">
              {t.onTable} · {text.sale.pieces(tab?.pieces ?? 0)}
            </span>
            <span className="text-3xl font-semibold tabular-nums tracking-tight text-foreground" data-slot="tab-total">
              {tab ? formatTotals(tab.totals) : formatMoney(0, currency)}
            </span>
          </div>

          {roundWaiting ? (
            <>
              <Button className="h-16 w-full text-xl" disabled={busy} onClick={() => send.mutate()}>
                <Plus className="size-6" aria-hidden />
                {send.isPending ? t.sending : t.addRound}
              </Button>
              <Button variant="ghost" className="h-11 w-full text-base" disabled={busy} onClick={() => changeRound(newRound())}>
                {t.clearRound}
              </Button>
              <p className="text-center text-sm text-muted-foreground">{t.roundNotSent}</p>
            </>
          ) : (
            <>
              <p className="text-base font-medium text-foreground">{t.pay}</p>
              <div className="grid grid-cols-2 gap-2">
                <Button className="h-16 text-xl" disabled={tab === null || busy} onClick={() => pay.mutate('cash')}>
                  <Banknote className="size-6" aria-hidden />
                  {text.sale.payCash}
                </Button>
                <Button className="h-16 text-xl" disabled={tab === null || busy} onClick={() => pay.mutate('card')}>
                  <CreditCard className="size-6" aria-hidden />
                  {text.sale.payCard}
                </Button>
              </div>
              {pay.isPending ? <p className="text-center text-sm text-muted-foreground">{t.paying}</p> : null}
            </>
          )}
        </div>
      </aside>
    </div>
  )
}

/**
 * Taking something off a table: how many pieces, and why.
 *
 * The request carries one id from the moment this screen opens, so a second
 * tap or a retry after a dropped connection is still one removal.
 */
function TakeOff({
  venue,
  staff,
  tableId,
  item,
  onDone,
  onKeep,
  onFailure,
}: {
  venue: DeviceVenue
  staff: DeviceStaff
  tableId: string
  item: TabItem
  /** Taken off. The tab as the server now has it; `emptied` when nothing is left. */
  onDone: (tab: Tab) => void
  onKeep: () => void
  onFailure: (error: unknown) => void
}) {
  const t = text.tab
  const [quantity, setQuantity] = useState(1)
  const [reason, setReason] = useState('')
  const [clientRequestId] = useState(() => crypto.randomUUID())
  const remove = useMutation({
    mutationFn: () => removeFromTab(venue.id, tableId, { clientRequestId, articleId: item.articleId, quantity, reason: reason.trim() }, staff.token),
    onSuccess: onDone,
    onError: onFailure,
  })
  const step = (next: number) => {
    remove.reset()
    setQuantity(Math.min(Math.max(next, 1), item.quantity))
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <section className="mx-auto w-full max-w-xl space-y-5 rounded-lg border border-border bg-surface p-5" data-slot="take-off">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t.takeOffTitle(item.articleName)}</h1>
          <p className="text-base text-muted-foreground">{t.takeOffHint}</p>
        </div>

        {item.quantity > 1 ? (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-muted px-4 py-3">
            <span className="text-base text-foreground">{t.takeOffQuantity}</span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon-touch"
                disabled={remove.isPending || quantity <= 1}
                aria-label={text.sale.fewer(item.articleName)}
                onClick={() => step(quantity - 1)}
              >
                <Minus aria-hidden />
              </Button>
              <span className="w-16 text-center text-xl font-semibold tabular-nums" data-slot="take-off-quantity">
                {quantity} / {item.quantity}
              </span>
              <Button
                variant="outline"
                size="icon-touch"
                disabled={remove.isPending || quantity >= item.quantity}
                aria-label={text.sale.more(item.articleName)}
                onClick={() => step(quantity + 1)}
              >
                <Plus aria-hidden />
              </Button>
            </div>
          </div>
        ) : null}

        <ReasonEntry
          id="till-take-off-reason"
          label={t.takeOffReasonLabel}
          quickReasons={t.takeOffReasons}
          value={reason}
          maxLength={REMOVAL_REASON_MAX}
          onChange={(next) => {
            remove.reset()
            setReason(next)
          }}
          disabled={remove.isPending}
        />

        <Problem message={remove.isError ? describeProblem(remove.error) : null} />

        <div className="grid gap-2 sm:grid-cols-2">
          <Button variant="outline" className="h-14 text-lg" disabled={remove.isPending} onClick={onKeep}>
            {t.keep}
          </Button>
          <Button className="h-14 text-lg" disabled={reason.trim() === '' || remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? t.removing : t.confirmTakeOff}
          </Button>
        </div>
      </section>
    </div>
  )
}
