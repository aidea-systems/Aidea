import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'

import { Problem } from '@/components/Problem'
import { getReceipt, listRegisterReceipts } from '@/data/api'
import { describeProblem } from '@/data/errors'
import type { Receipt as ReceiptData, ReceiptSummary } from '@/data/types'
import { EmptyState } from '@/design/patterns/EmptyState'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { formatMoney } from '@/domain/amount'
import { formatDayTime } from '@/domain/time'
import type { DeviceRegister, DeviceVenue } from '@/state/device'
import { text } from '@/text'

import { ReceiptScreen } from './Receipt'

/**
 * The receipts this register has issued, newest first: sales and
 * cancellations, of this shift and of the ones before it. Read a screen at a
 * time; "Show earlier" asks for the next.
 *
 * Only this register's receipts are here, because a receipt is cancelled on
 * the register that issued it.
 *
 * The list is read again every time it is opened, and until the answer is in
 * it shows that it is loading, never the rows it remembers: a receipt rung up
 * or cancelled a moment ago must not be missing or look as it did before.
 */
export function Receipts({
  venue,
  register,
  shiftId,
  onOpen,
  onBack,
}: {
  venue: DeviceVenue
  register: DeviceRegister
  /** The register's open shift. Receipts of earlier shifts are set apart from its own. */
  shiftId: string
  onOpen: (receiptId: string) => void
  onBack: () => void
}) {
  const t = text.receipts
  const pages = useInfiniteQuery({
    queryKey: ['receipts', venue.id, register.id],
    queryFn: ({ pageParam }) => listRegisterReceipts(venue.id, register.id, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
  // Being read for the first time, or again from the top ("Show earlier" adds to what is shown and is neither).
  const reading = pages.isPending || (pages.isRefetching && !pages.isFetchingNextPage)
  const receipts = pages.data?.pages.flatMap((page) => page.receipts) ?? []
  // Newest first, and this shift is the newest: everything from here on is older.
  const firstEarlier = receipts.findIndex((receipt) => receipt.shiftId !== shiftId)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <div className="mx-auto w-full max-w-2xl space-y-4">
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

        {reading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-16 w-full" />
            ))}
          </div>
        ) : pages.isError ? (
          <div className="space-y-3">
            <Problem message={describeProblem(pages.error)} />
            <Button variant="outline" size="touch" onClick={() => void pages.refetch()}>
              {text.retry}
            </Button>
          </div>
        ) : receipts.length === 0 ? (
          <EmptyState size="sm" title={t.none} />
        ) : (
          <>
            <ul className="space-y-2" data-slot="receipt-list">
              {receipts.map((receipt, index) => (
                <li key={receipt.id} className="space-y-2">
                  {index === firstEarlier ? (
                    <p className="pt-2 text-sm font-medium text-muted-foreground" data-slot="before-this-shift">
                      {t.beforeThisShift}
                    </p>
                  ) : null}
                  <ReceiptRow receipt={receipt} onOpen={() => onOpen(receipt.id)} />
                </li>
              ))}
            </ul>
            {pages.hasNextPage ? (
              <Button variant="outline" className="h-12 w-full text-base" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>
                {pages.isFetchingNextPage ? text.loading : t.earlier}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

/** One receipt in the list. A sale that was taken back is struck through; the receipt that took it back is marked as one. */
function ReceiptRow({ receipt, onOpen }: { receipt: ReceiptSummary; onOpen: () => void }) {
  const t = text.receipts
  const cancelled = receipt.cancelledByReceiptId !== null
  const cancellation = receipt.kind === 'cancellation'
  return (
    <Button
      variant="outline"
      className="h-auto min-h-16 w-full justify-between gap-3 px-4 py-2.5 text-left whitespace-normal"
      onClick={onOpen}
      data-slot="receipt-row"
      data-kind={receipt.kind}
      data-cancelled={cancelled ? 'yes' : 'no'}
    >
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-lg font-medium tabular-nums">{receipt.receiptNumber}</span>
          {cancelled ? <Mark>{t.cancelled}</Mark> : null}
          {cancellation ? <Mark>{t.cancellation}</Mark> : null}
        </span>
        <span className="block text-sm text-muted-foreground">
          {formatDayTime(receipt.issuedAt)} · {receipt.operatorName} · {t.paidBy[receipt.paymentMethod]}
        </span>
      </span>
      <span className={`text-lg font-medium tabular-nums ${cancellation ? 'text-bad' : cancelled ? 'text-muted-foreground line-through' : ''}`}>
        {formatMoney(receipt.total, receipt.currency)}
      </span>
    </Button>
  )
}

function Mark({ children }: { children: string }) {
  return <span className="rounded-md bg-bad-soft px-2 py-0.5 text-sm font-medium text-bad">{children}</span>
}

/**
 * One receipt from the list, read from the server every time it is opened
 * and never kept (`gcTime: 0`), so that it is shown as it stands now. A sale
 * that still stands can be cancelled from here; a cancelled one and a
 * cancellation cannot, and say why on the receipt itself.
 */
export function ReceiptDetail({
  venue,
  receiptId,
  onCancel,
  onBack,
}: {
  venue: DeviceVenue
  receiptId: string
  onCancel: (receipt: ReceiptData) => void
  onBack: () => void
}) {
  const receipt = useQuery({ queryKey: ['receipt', venue.id, receiptId], queryFn: () => getReceipt(venue.id, receiptId), gcTime: 0 })

  if (receipt.isPending) {
    return (
      <div className="mx-auto w-full max-w-md p-4">
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }
  if (receipt.isError) {
    return (
      <div className="mx-auto w-full max-w-md space-y-3 p-4">
        <Problem message={describeProblem(receipt.error)} />
        <Button variant="outline" size="touch" onClick={() => void receipt.refetch()}>
          {text.retry}
        </Button>
        <Button variant="ghost" size="touch" onClick={onBack}>
          {text.receipts.backToList}
        </Button>
      </div>
    )
  }

  // A receipt issued for another part of the system, a hotel guest's bill, is cancelled there, not here.
  const stands = receipt.data.kind === 'sale' && receipt.data.cancelledByReceiptId === null && receipt.data.sourceModule === null
  return (
    <ReceiptScreen receipt={receipt.data}>
      {stands ? (
        <Button variant="destructive" className="h-14 w-full text-lg" onClick={() => onCancel(receipt.data)}>
          {text.cancelReceipt.action}
        </Button>
      ) : null}
      <Button variant="outline" className="h-14 w-full text-lg" onClick={onBack}>
        {text.receipts.backToList}
      </Button>
    </ReceiptScreen>
  )
}
