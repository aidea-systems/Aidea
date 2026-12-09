import type { ReactNode } from 'react'

import { Button } from '@/design/ui/button'
import type { Receipt as ReceiptData } from '@/data/types'
import { formatMoney, formatQuantity, formatRate } from '@/domain/amount'
import { formatDateTime } from '@/domain/time'
import { text } from '@/text'

/** A receipt on its own screen, with what can be done next below it. */
export function ReceiptScreen({ receipt, heading, children }: { receipt: ReceiptData; heading?: string; children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <div className="mx-auto w-full max-w-md space-y-4">
        {heading ? <h1 className="text-2xl font-semibold tracking-tight text-foreground">{heading}</h1> : null}
        <ReceiptPaper receipt={receipt} />
        {children}
      </div>
    </div>
  )
}

/**
 * The receipt just issued, and the way on: to the next sale, or back to the
 * tables when it was a table that paid (`nextLabel`).
 */
export function Receipt({ receipt, onNext, nextLabel = text.receipt.next }: { receipt: ReceiptData; onNext: () => void; nextLabel?: string }) {
  return (
    <ReceiptScreen receipt={receipt}>
      <Button className="h-16 w-full text-xl" onClick={onNext} autoFocus>
        {nextLabel}
      </Button>
    </ReceiptScreen>
  )
}

/**
 * The receipt the server issued, as the guest's copy would read: number,
 * time, who served, what was sold, the tax inside the price, the total.
 *
 * A receipt handled by the fiscalization simulator has been seen by no tax
 * authority. The server sends the sentence that must stand on it, and it is
 * shown first and large. It is not this app's to leave out.
 *
 * A receipt is never changed. One that was taken back says which receipt
 * cancelled it; that second receipt is a cancellation, says which receipt it
 * takes back and why, and carries the same lines with every amount negative.
 */
export function ReceiptPaper({ receipt }: { receipt: ReceiptData }) {
  const t = text.receipt
  const money = (amount: number) => formatMoney(amount, receipt.currency)

  return (
    <article className="space-y-4 rounded-lg border border-border bg-surface p-5" aria-label={t.title} data-slot="receipt">
      {receipt.fiscal.notice ? (
        <p className="rounded-lg bg-warn-soft px-3 py-2 text-center text-base font-semibold tracking-wide text-warn" data-slot="fiscal-notice">
          {receipt.fiscal.notice}
        </p>
      ) : null}

      {receipt.kind === 'cancellation' ? (
        <div className="space-y-1 rounded-lg bg-bad-soft px-3 py-2 text-base text-bad" data-slot="receipt-cancellation">
          <p className="font-semibold">{t.cancellation}</p>
          {receipt.cancels ? <p>{t.cancels(receipt.cancels.receiptNumber)}</p> : null}
          {receipt.cancellationReason ? (
            <p>
              {t.reason}: {receipt.cancellationReason}
            </p>
          ) : null}
        </div>
      ) : null}
      {receipt.cancelledBy ? (
        <p className="rounded-lg bg-bad-soft px-3 py-2 text-base font-medium text-bad" data-slot="receipt-cancelled-by">
          {t.cancelledBy(receipt.cancelledBy.receiptNumber, formatDateTime(receipt.cancelledBy.issuedAt))}
        </p>
      ) : null}

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-base">
        <dt className="text-muted-foreground">{t.number}</dt>
        <dd className="text-right font-medium tabular-nums" data-slot="receipt-number">
          {receipt.receiptNumber}
        </dd>
        <dt className="text-muted-foreground">{t.issued}</dt>
        <dd className="text-right tabular-nums">{formatDateTime(receipt.issuedAt)}</dd>
        <dt className="text-muted-foreground">{t.operator}</dt>
        <dd className="text-right">{receipt.operatorName}</dd>
      </dl>

      <ul className="divide-y divide-border border-y border-border">
        {receipt.lines.map((line) => (
          <li key={line.lineNumber} className="flex items-baseline justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-lg">{line.articleName}</p>
              <p className="text-sm text-muted-foreground tabular-nums">
                {formatQuantity(line.quantity)} × {money(line.unitPrice)}
              </p>
            </div>
            <span className="text-lg tabular-nums">{money(line.lineTotal)}</span>
          </li>
        ))}
      </ul>

      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-base">
        <dt className="text-muted-foreground">{t.net}</dt>
        <dd className="text-right tabular-nums">{money(receipt.totalNet)}</dd>
        {receipt.taxes.map((tax) => (
          <TaxRows key={`${tax.vatRateBp}-${tax.consumptionTaxRateBp}`} tax={tax} money={money} />
        ))}
        <dt className="pt-2 text-xl font-semibold">{t.total}</dt>
        <dd className="pt-2 text-right text-2xl font-semibold tabular-nums" data-slot="receipt-total">
          {money(receipt.total)}
        </dd>
        <dt className="text-muted-foreground">{t.paidBy[receipt.paymentMethod]}</dt>
        <dd />
      </dl>

      {receipt.fiscal.status === 'pending' ? (
        <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-muted-foreground">{t.pending}</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <dt>{t.zki}</dt>
          <dd className="text-right break-all tabular-nums">{receipt.fiscal.zki}</dd>
          <dt>{t.jir}</dt>
          <dd className="text-right break-all tabular-nums">{receipt.fiscal.jir}</dd>
        </dl>
      )}
    </article>
  )
}

/** The tax inside the price for one pair of rates. A tax at 0 % has no row. */
function TaxRows({ tax, money }: { tax: ReceiptData['taxes'][number]; money: (amount: number) => string }) {
  const t = text.receipt
  return (
    <>
      {tax.vatRateBp > 0 ? (
        <>
          <dt className="text-muted-foreground">{t.vat(formatRate(tax.vatRateBp))}</dt>
          <dd className="text-right tabular-nums">{money(tax.vat)}</dd>
        </>
      ) : null}
      {tax.consumptionTaxRateBp > 0 ? (
        <>
          <dt className="text-muted-foreground">{t.consumptionTax(formatRate(tax.consumptionTaxRateBp))}</dt>
          <dd className="text-right tabular-nums">{money(tax.consumptionTax)}</dd>
        </>
      ) : null}
    </>
  )
}
