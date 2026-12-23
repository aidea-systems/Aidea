import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { formatMoney } from '@/core/format'
import { Button } from '@/design/ui/button'
import { Checkbox } from '@/design/ui/checkbox'
import { Input } from '@/design/ui/input'
import {
  BillChangedError,
  listDeskRegisters,
  payGuestBill,
  type BillNumber,
  type GuestBillView,
  type PaymentMethod,
  type StayPaymentView,
} from '@/data/repositories'
import { Field, SelectField, actionMessage, useUnit } from '@/modules/shared'

import { BUYER_ADDRESS_MAX, BUYER_NAME_MAX, oibProblem } from '../lib/buyer'
import { PAYMENT_METHOD } from '../lib/labels'

import { useDeskLogIn } from './DeskOperator'

/**
 * Taking the payment of a guest's bill at the reception.
 *
 * The original records a payment as a plain entry with an amount typed in.
 * Here a payment is an invoice: a receipt of the till, issued at the
 * reception's register by a person the law wants named on it (ADR 0025). So
 * this form differs from the original's in four ways:
 *
 * - **No amount is typed.** A bill is paid whole; what is paid is what the
 *   server works the bill out to.
 * - **Someone says who they are**, with the name and PIN they use at a till
 *   (see DeskOperator).
 * - **Card or cash.** A payment by bank transfer is an e-invoice to a
 *   company, which is not built.
 * - **For a guest in the house, paying is checking out**: the stay ends with
 *   the invoice, so the nights on it are the nights stayed.
 *
 * One more thing is not the original's (decided with the user): **"Invoice
 * to a company"**. A company that pays at the desk gets the invoice in its
 * own name: its name, address and OIB are typed here, stored with the
 * receipt and printed on it, and the OIB goes to the tax authority (ADR
 * 0022, "A receipt with a buyer"). They are typed with each payment: there
 * is no register of companies. Above 700.00 EUR a company may not pay in
 * cash, which the server refuses with a sentence.
 */
export function TakePayment({ bill, onPaid }: { bill: GuestBillView; onPaid: (done: { bill: GuestBillView; payment: StayPaymentView }) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const unpaid = bill.bills.filter((entry) => !entry.invoiced && entry.charges > 0)
  const [chosen, setChosen] = useState<BillNumber | null>(null)
  const part = unpaid.find((entry) => entry.bill === chosen) ?? unpaid[0]
  const [method, setMethod] = useState<PaymentMethod>('card')
  const [registerId, setRegisterId] = useState<string | null>(null)
  // The company the invoice is made out to, when it is not the guest's own. Kept nowhere but here.
  const [toCompany, setToCompany] = useState(false)
  const [company, setCompany] = useState({ name: '', address: '', oib: '' })
  const [oibLeft, setOibLeft] = useState(false)
  // What the server said a bill comes to when it was not what is shown: asked again with that, once the guest was told.
  const [corrected, setCorrected] = useState<Partial<Record<BillNumber, number>>>({})
  // One id for every attempt to pay this bill from this form: a second tap, or a retry after a dropped connection, is the same payment.
  const requestIds = useRef<Partial<Record<BillNumber, string>>>({})

  // Read when the form opens and never from memory: who works here and which register is in use can change.
  const registers = useQuery({ queryKey: ['unit', unitId, 'desk-registers'], queryFn: () => listDeskRegisters(unitId), gcTime: 0 })
  const register = registers.data?.find((entry) => entry.id === registerId) ?? registers.data?.[0]
  const inHouse = bill.reservation.status === 'in-house'

  const pay = useMutation({
    mutationFn: async () => {
      if (!part || !register) throw new Error('Nothing to pay, or no register to issue the invoice at.')
      await desk.ensure()
      const clientRequestId = (requestIds.current[part.bill] ??= crypto.randomUUID())
      const done = await payGuestBill(unitId, bill.reservation.id, {
        clientRequestId,
        bill: part.bill,
        method,
        registerId: register.id,
        expected: corrected[part.bill] ?? part.balance,
        ...(toCompany ? { buyer: { name: company.name.trim(), address: company.address.trim(), oib: company.oib.trim() } } : {}),
      })
      // The bill, the front desk, the rooms: the stay may have ended with this.
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      return done
    },
    onSuccess: (done) => {
      // A second bill of the same stay is the guest's own unless the company is named again.
      setToCompany(false)
      setCompany({ name: '', address: '', oib: '' })
      setOibLeft(false)
      onPaid(done)
    },
    onError: (error) => {
      if (error instanceof BillChangedError && part) setCorrected((was) => ({ ...was, [part.bill]: error.total }))
      desk.clearPin()
      toast.error(actionMessage(error))
    },
  })
  const desk = useDeskLogIn({ verb: 'Taken', busy: pay.isPending })

  if (!part) return null
  const oibWrong = company.oib.trim() === '' ? null : oibProblem(company.oib)
  const companyReady = !toCompany || (company.name.trim() !== '' && company.address.trim() !== '' && company.oib.trim() !== '' && oibWrong === null)
  const total = corrected[part.bill] ?? part.balance
  const ready = register !== undefined && desk.ready && companyReady

  return (
    <div data-slot="take-payment" className="grid gap-3">
      {unpaid.length > 1 ? (
        <SelectField
          label="Bill to pay"
          value={String(part.bill)}
          onChange={(value) => setChosen(value === '2' ? 2 : 1)}
          options={unpaid.map((entry) => ({ value: String(entry.bill), label: `${entry.label} · ${formatMoney(entry.balance)}` }))}
          hint="Each bill is a payment and an invoice of its own."
        />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Paid by"
          value={method}
          onChange={(value) => setMethod(value === 'cash' ? 'cash' : 'card')}
          options={(Object.keys(PAYMENT_METHOD) as PaymentMethod[]).map((value) => ({ value, label: PAYMENT_METHOD[value] }))}
        />
        {(registers.data?.length ?? 0) > 1 && register ? (
          <SelectField label="Register" value={register.id} onChange={setRegisterId} options={(registers.data ?? []).map((entry) => ({ value: entry.id, label: entry.label }))} />
        ) : null}
      </div>

      <label className="flex cursor-pointer items-center gap-3 max-md:min-h-11">
        <Checkbox checked={toCompany} onCheckedChange={(value) => setToCompany(value === true)} disabled={pay.isPending} data-slot="to-company" />
        <span className="text-base text-foreground">Invoice to a company</span>
      </label>
      {toCompany ? (
        <div data-slot="invoice-buyer-fields" className="grid gap-3 rounded-md border border-border p-3">
          <Field label="Company name">
            {(control) => (
              <Input {...control} value={company.name} maxLength={BUYER_NAME_MAX} autoComplete="off" onChange={(event) => setCompany((was) => ({ ...was, name: event.target.value }))} className="max-md:h-11" />
            )}
          </Field>
          <Field label="Address" hint="Street, postal code and town, in one line.">
            {(control) => (
              <Input {...control} value={company.address} maxLength={BUYER_ADDRESS_MAX} autoComplete="off" onChange={(event) => setCompany((was) => ({ ...was, address: event.target.value }))} className="max-md:h-11" />
            )}
          </Field>
          <Field label="OIB" {...(oibLeft && oibWrong ? { error: oibWrong } : {})}>
            {(control) => (
              <Input
                {...control}
                value={company.oib}
                inputMode="numeric"
                autoComplete="off"
                maxLength={20}
                onChange={(event) => setCompany((was) => ({ ...was, oib: event.target.value }))}
                onBlur={() => setOibLeft(true)}
                className="max-md:h-11"
              />
            )}
          </Field>
          <p className="text-sm text-muted-foreground">
            The invoice is issued in the company's name, and its OIB is sent to the tax authority with it. A company may pay at most €700.00 in cash for one invoice. One that pays by bank transfer cannot be invoiced here yet: check the guest out
            without payment.
          </p>
        </div>
      ) : null}

      {desk.fields}

      {registers.isSuccess && !register ? (
        <p role="alert" className="text-sm text-bad">
          This property has no register an invoice can be issued at. One is attached in the till's settings.
        </p>
      ) : null}
      {corrected[part.bill] !== undefined ? (
        <p role="alert" data-slot="bill-changed" className="rounded-md border border-warn bg-warn-soft px-3 py-2 text-sm text-foreground">
          {`The bill comes to ${formatMoney(total)}, not ${formatMoney(part.balance)}: something was recorded meanwhile, or the guest leaves before the last night booked. Nothing was taken yet. Tell the guest the new amount.`}
        </p>
      ) : null}
      <Button onClick={() => pay.mutate()} disabled={!ready || pay.isPending} data-slot="pay" className="max-md:h-11">
        {pay.isPending ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
        {`Take ${formatMoney(total)}${inHouse ? ' and check out' : ''}`}
      </Button>
      <p className="text-sm text-muted-foreground">
        {`The invoice is a receipt of the till${register ? `, issued at ${register.label}` : ''}. Its drawer must be counted in at the till first.${inHouse ? ' Taking the payment ends the stay.' : ''}`}
      </p>
    </div>
  )
}
