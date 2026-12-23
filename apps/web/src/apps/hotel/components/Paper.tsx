import type { ReactNode } from 'react'

import type { BillNumber, GuestBillView, StayInvoiceView } from '@/data/repositories'

import { PAPER, PAPER_PAYMENT, both, paperAmount, paperDate, paperDateTime, paperQuantity, paperRate, type Words } from '../lib/paper'

/**
 * What the reception hands a guest on paper: the invoice of a stay, the
 * receipt that takes an invoice back, and a bill shown before it is paid.
 * Rendered inside a `PrintSheet`; never shown on a screen. Not in the
 * original, which prints nothing (decided with the user).
 *
 * What an invoice must carry is in ADR 0022, "Printing a receipt": the
 * issuer with its OIB and the premises' address, the buyer with its
 * address and OIB when the invoice is a business's, the number in three
 * parts, the time of issue, the operator, the payment method, each line,
 * what is no base for VAT apart from the taxed lines, the base and the tax
 * for each rate, the total, the ZKI and the JIR. **No QR code is printed
 * while fiscalization is simulated**, and a simulated receipt says in
 * large letters that it is not a fiscalized invoice. The words are in
 * `lib/paper.ts`: Croatian with English beside it.
 */

/** A stay as the page names it. The guest's name is on their own invoice and nowhere else on paper. */
export interface PaperStay {
  guestName: string
  code: string
  roomNumber: string
  arrival: Date
  departure: Date
}

const Label = ({ words }: { words: Words }) => (
  <>
    {words[0]} <span className="font-normal">/ {words[1]}</span>
  </>
)

/** The sentence a document that is no fiscalized invoice must visibly carry (Zakon o fiskalizaciji, čl. 29; ADR 0022, decision 6). */
function NotFiscalized() {
  return (
    <p data-slot="paper-not-fiscal" className="my-4 border-2 border-black px-3 py-2 text-center text-[15pt] font-bold tracking-wide">
      {PAPER.notFiscalized[0]}
      <span className="block text-[10pt] font-normal tracking-normal">{PAPER.notFiscalized[1]}</span>
    </p>
  )
}

function Fact({ words, children }: { words: Words; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt>
        <Label words={words} />
      </dt>
      <dd className="text-right font-semibold whitespace-nowrap">{children}</dd>
    </div>
  )
}

function StayFacts({ stay }: { stay: PaperStay }) {
  return (
    <dl className="my-4 grid grid-cols-2 gap-x-8 gap-y-1 border-y border-black py-2">
      <Fact words={PAPER.guest}>{stay.guestName}</Fact>
      <Fact words={PAPER.room}>{stay.roomNumber}</Fact>
      <Fact words={PAPER.stay}>{`${paperDate(stay.arrival)} – ${paperDate(stay.departure)}`}</Fact>
      <Fact words={PAPER.reservation}>{stay.code}</Fact>
    </dl>
  )
}

const th = 'border-b border-black py-1 text-left font-semibold'
const thRight = `${th} text-right`
const td = 'border-b border-black/30 py-1 align-top'
const tdRight = `${td} text-right whitespace-nowrap`

/** An invoice of a stay, or the receipt that takes one back, as the till holds it. */
export function InvoicePaper({ invoice, stay }: { invoice: StayInvoiceView; stay: PaperStay }) {
  const taxed = invoice.lines.filter((line) => !line.passThrough)
  const notTaxed = invoice.lines.filter((line) => line.passThrough)
  const title = invoice.cancels ? PAPER.cancellation : PAPER.invoice

  return (
    <article data-slot="invoice-paper">
      <header className="grid grid-cols-[2fr_3fr] gap-8">
        <div data-slot="paper-issuer">
          <p className="text-[13pt] font-bold">{invoice.issuer.name}</p>
          <p>{`OIB: ${invoice.issuer.oib}`}</p>
          <p className="mt-2 font-semibold">{invoice.issuer.premises.name}</p>
          {invoice.issuer.premises.address.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
        <div>
          <h1 className="text-right text-[16pt] font-bold">
            <Label words={title} />
          </h1>
          <dl className="mt-2 space-y-0.5">
            <Fact words={PAPER.number}>{invoice.receiptNumber}</Fact>
            <Fact words={PAPER.issued}>{paperDateTime(invoice.issuedAt)}</Fact>
            <Fact words={PAPER.operator}>{invoice.operatorName}</Fact>
            <Fact words={PAPER.payment}>{both(PAPER_PAYMENT[invoice.method])}</Fact>
          </dl>
        </div>
      </header>

      {invoice.notice ? <NotFiscalized /> : null}

      {invoice.cancels ? (
        <p data-slot="paper-cancels" className="mt-4">
          <span className="font-semibold">
            <Label words={PAPER.cancels} /> {invoice.cancels.receiptNumber}.
          </span>{' '}
          <Label words={PAPER.reason} />: {invoice.cancels.reason}
        </p>
      ) : null}

      {invoice.buyer ? (
        // An invoice to a business names it with its address and OIB (Zakon o PDV-u, čl. 79 st. 1 t. 3).
        <section data-slot="paper-buyer" className="mt-4">
          <p>
            <Label words={PAPER.buyer} />
          </p>
          <p className="text-[12pt] font-bold">{invoice.buyer.name}</p>
          <p>{invoice.buyer.address}</p>
          <p>{`OIB: ${invoice.buyer.oib}`}</p>
        </section>
      ) : null}

      <StayFacts stay={stay} />

      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th scope="col" className={th}>
              <Label words={PAPER.description} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.quantity} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.price} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.amount} /> ({invoice.currency})
            </th>
          </tr>
        </thead>
        <tbody>
          {taxed.map((line) => (
            <tr key={line.id}>
              <td className={td}>{line.description}</td>
              <td className={tdRight}>{paperQuantity(line.quantity)}</td>
              <td className={tdRight}>{paperAmount(line.unitPrice)}</td>
              <td className={tdRight}>{paperAmount(line.amount)}</td>
            </tr>
          ))}
          {notTaxed.length > 0 ? (
            <tr>
              <th scope="colgroup" colSpan={4} className="pt-3 pb-1 text-left font-semibold">
                <Label words={PAPER.notTaxed} />
              </th>
            </tr>
          ) : null}
          {notTaxed.map((line) => (
            <tr key={line.id}>
              <td className={td}>{line.description}</td>
              <td className={tdRight}>{paperQuantity(line.quantity)}</td>
              <td className={tdRight}>{paperAmount(line.unitPrice)}</td>
              <td className={tdRight}>{paperAmount(line.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={3} className="pt-2 text-right text-[13pt] font-bold">
              <Label words={PAPER.total} /> ({invoice.currency})
            </th>
            <td data-slot="paper-total" className="pt-2 text-right text-[13pt] font-bold whitespace-nowrap">
              {paperAmount(invoice.total)}
            </td>
          </tr>
        </tfoot>
      </table>

      <table data-slot="paper-taxes" className="mt-6 w-full border-collapse">
        <caption className="pb-1 text-left font-semibold">
          <Label words={PAPER.taxes} /> ({invoice.currency})
        </caption>
        <thead>
          <tr>
            <th scope="col" className={th}>
              <Label words={PAPER.rate} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.base} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.vat} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.consumptionTax} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.total} />
            </th>
          </tr>
        </thead>
        <tbody>
          {invoice.taxes.map((tax) => (
            <tr key={`${tax.vatPct}:${tax.consumptionTaxPct}`}>
              <td className={td}>
                {`${PAPER.vat[0]} ${paperRate(tax.vatPct)}`}
                {tax.consumptionTaxPct > 0 ? `, ${PAPER.consumptionTax[0].toLowerCase()} ${paperRate(tax.consumptionTaxPct)}` : ''}
              </td>
              <td className={tdRight}>{paperAmount(tax.net)}</td>
              <td className={tdRight}>{paperAmount(tax.vat)}</td>
              <td className={tdRight}>{paperAmount(tax.consumptionTax)}</td>
              <td className={tdRight}>{paperAmount(tax.gross)}</td>
            </tr>
          ))}
          {invoice.touristTax !== 0 ? (
            <tr>
              <td className={td} colSpan={4}>
                <Label words={PAPER.touristTax} /> (<Label words={PAPER.notTaxed} />)
              </td>
              <td className={tdRight}>{paperAmount(invoice.touristTax)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <footer data-slot="paper-fiscal" className="mt-6 space-y-0.5 text-[9.5pt]">
        {invoice.notice ? (
          <p className="font-semibold">
            <Label words={PAPER.simulated} />
          </p>
        ) : null}
        {invoice.zki ? <p>{`ZKI: ${invoice.zki}`}</p> : null}
        {invoice.jir ? (
          <p>{`JIR: ${invoice.jir}`}</p>
        ) : (
          <p>
            <Label words={PAPER.notConfirmed} />
          </p>
        )}
      </footer>
    </article>
  )
}

/**
 * A bill as it stands, for a guest who asks what they owe. It states what
 * is to be paid before any invoice exists, so the law's sentence stands
 * on it whether fiscalization is simulated or not (čl. 29).
 */
export function BillPaper({ bill, shown, hotelName, at }: { bill: GuestBillView; shown: BillNumber; hotelName: string; at: Date }) {
  const reservation = bill.reservation
  // A charge that was taken off and the line that took it off are left out: together they come to nothing.
  const lines = bill.lines.filter((line) => line.bill === shown && !line.struck)
  const totals = bill.bills.find((entry) => entry.bill === shown) ?? bill.bills[0]
  if (!totals) return null

  return (
    <article data-slot="bill-paper">
      <header className="grid grid-cols-[2fr_3fr] gap-8">
        <p className="text-[13pt] font-bold">{hotelName}</p>
        <div>
          <h1 className="text-right text-[16pt] font-bold">
            <Label words={PAPER.preview} />
          </h1>
          <dl className="mt-2 space-y-0.5">
            <Fact words={PAPER.shown}>{paperDateTime(at)}</Fact>
          </dl>
        </div>
      </header>

      <NotFiscalized />

      <StayFacts stay={{ guestName: reservation.guestName, code: bill.bills.length > 1 ? `${reservation.code} · ${totals.label}` : reservation.code, roomNumber: reservation.roomNumber, arrival: reservation.arrival, departure: reservation.departure }} />

      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th scope="col" className={th}>
              <Label words={PAPER.date} />
            </th>
            <th scope="col" className={th}>
              <Label words={PAPER.description} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.amount} /> ({bill.currency})
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id}>
              <td className={`${td} whitespace-nowrap`}>{paperDate(line.date)}</td>
              <td className={td}>{line.description}</td>
              <td className={tdRight}>{paperAmount(line.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={2} className="pt-2 text-right text-[13pt] font-bold">
              <Label words={PAPER.total} /> ({bill.currency})
            </th>
            <td data-slot="paper-total" className="pt-2 text-right text-[13pt] font-bold whitespace-nowrap">
              {paperAmount(totals.charges)}
            </td>
          </tr>
        </tfoot>
      </table>

      <table data-slot="paper-taxes" className="mt-6 w-full border-collapse">
        <caption className="pb-1 text-left font-semibold">
          <Label words={PAPER.taxes} /> ({bill.currency})
        </caption>
        <thead>
          <tr>
            <th scope="col" className={th}>
              <Label words={PAPER.rate} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.base} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.vat} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.consumptionTax} />
            </th>
            <th scope="col" className={thRight}>
              <Label words={PAPER.total} />
            </th>
          </tr>
        </thead>
        <tbody>
          {totals.taxes.map((tax) => (
            <tr key={`${tax.vatPct}:${tax.consumptionTaxPct}`}>
              <td className={td}>
                {`${PAPER.vat[0]} ${paperRate(tax.vatPct)}`}
                {tax.consumptionTaxPct > 0 ? `, ${PAPER.consumptionTax[0].toLowerCase()} ${paperRate(tax.consumptionTaxPct)}` : ''}
              </td>
              <td className={tdRight}>{paperAmount(tax.net)}</td>
              <td className={tdRight}>{paperAmount(tax.vat)}</td>
              <td className={tdRight}>{paperAmount(tax.consumptionTax)}</td>
              <td className={tdRight}>{paperAmount(tax.gross)}</td>
            </tr>
          ))}
          {totals.touristTax !== 0 ? (
            <tr>
              <td className={td} colSpan={4}>
                <Label words={PAPER.touristTax} /> (<Label words={PAPER.notTaxed} />)
              </td>
              <td className={tdRight}>{paperAmount(totals.touristTax)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </article>
  )
}
