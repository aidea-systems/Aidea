import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { formatMoney } from '@/core/format'
import { Button } from '@/design/ui/button'
import {
  listDeskRegisters,
  payGuestBill,
  type BillNumber,
  type GuestBillView,
  type PaymentMethod,
  type StayPaymentView,
} from '@/data/repositories'
import { SelectField, actionMessage, useUnit } from '@/modules/shared'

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
 */
export function TakePayment({ bill, onPaid }: { bill: GuestBillView; onPaid: (done: { bill: GuestBillView; payment: StayPaymentView }) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const unpaid = bill.bills.filter((entry) => !entry.invoiced && entry.charges > 0)
  const [chosen, setChosen] = useState<BillNumber | null>(null)
  const part = unpaid.find((entry) => entry.bill === chosen) ?? unpaid[0]
  const [method, setMethod] = useState<PaymentMethod>('card')
  const [registerId, setRegisterId] = useState<string | null>(null)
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
      const done = await payGuestBill(unitId, bill.reservation.id, { clientRequestId, bill: part.bill, method, registerId: register.id })
      // The bill, the front desk, the rooms: the stay may have ended with this.
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      return done
    },
    onSuccess: onPaid,
    onError: (error) => {
      desk.clearPin()
      toast.error(actionMessage(error))
    },
  })
  const desk = useDeskLogIn({ verb: 'Taken', busy: pay.isPending })

  if (!part) return null
  const ready = register !== undefined && desk.ready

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

      {desk.fields}

      {registers.isSuccess && !register ? (
        <p role="alert" className="text-sm text-bad">
          This property has no register an invoice can be issued at. One is attached in the till's settings.
        </p>
      ) : null}
      <Button onClick={() => pay.mutate()} disabled={!ready || pay.isPending} data-slot="pay" className="max-md:h-11">
        {pay.isPending ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
        {`Take ${formatMoney(part.balance)}${inHouse ? ' and check out' : ''}`}
      </Button>
      <p className="text-sm text-muted-foreground">
        {`The invoice is a receipt of the till${register ? `, issued at ${register.label}` : ''}. Its drawer must be counted in at the till first.${inHouse ? ' Taking the payment ends the stay.' : ''}`}
      </p>
    </div>
  )
}
