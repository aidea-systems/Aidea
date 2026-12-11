import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { formatMoney } from '@/core/format'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import {
  listDeskRegisters,
  listDeskStaff,
  logInAtDesk,
  logOutOfDesk,
  payGuestBill,
  useDeskOperator,
  type BillNumber,
  type GuestBillView,
  type PaymentMethod,
  type StayPaymentView,
} from '@/data/repositories'
import { Field, SelectField, actionMessage, useUnit } from '@/modules/shared'

import { PAYMENT_METHOD } from '../lib/labels'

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
 * - **Someone says who they are**, with the name and PIN they use at a till.
 *   The desk remembers them until the page is reloaded or they step away.
 * - **Card or cash.** A payment by bank transfer is an e-invoice to a
 *   company, which is not built.
 * - **For a guest in the house, paying is checking out**: the stay ends with
 *   the invoice, so the nights on it are the nights stayed.
 */
export function TakePayment({ bill, onPaid }: { bill: GuestBillView; onPaid: (done: { bill: GuestBillView; payment: StayPaymentView }) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const operator = useDeskOperator(unitId)
  const unpaid = bill.bills.filter((entry) => !entry.invoiced && entry.charges > 0)
  const [chosen, setChosen] = useState<BillNumber | null>(null)
  const part = unpaid.find((entry) => entry.bill === chosen) ?? unpaid[0]
  const [method, setMethod] = useState<PaymentMethod>('card')
  const [registerId, setRegisterId] = useState<string | null>(null)
  const [staffMemberId, setStaffMemberId] = useState('')
  const [pin, setPin] = useState('')
  // One id for every attempt to pay this bill from this form: a second tap, or a retry after a dropped connection, is the same payment.
  const requestIds = useRef<Partial<Record<BillNumber, string>>>({})

  // Read when the form opens and never from memory: who works here and which register is in use can change.
  const registers = useQuery({ queryKey: ['unit', unitId, 'desk-registers'], queryFn: () => listDeskRegisters(unitId), gcTime: 0 })
  const staff = useQuery({ queryKey: ['unit', unitId, 'desk-staff'], queryFn: () => listDeskStaff(unitId), enabled: operator === null, gcTime: 0 })
  const register = registers.data?.find((entry) => entry.id === registerId) ?? registers.data?.[0]
  const inHouse = bill.reservation.status === 'in-house'

  const pay = useMutation({
    mutationFn: async () => {
      if (!part || !register) throw new Error('Nothing to pay, or no register to issue the invoice at.')
      if (operator === null) {
        await logInAtDesk(unitId, staffMemberId, pin)
        setPin('')
      }
      const clientRequestId = (requestIds.current[part.bill] ??= crypto.randomUUID())
      const done = await payGuestBill(unitId, bill.reservation.id, { clientRequestId, bill: part.bill, method, registerId: register.id })
      // The bill, the front desk, the rooms: the stay may have ended with this.
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      return done
    },
    onSuccess: onPaid,
    onError: (error) => {
      setPin('')
      toast.error(actionMessage(error))
    },
  })

  if (!part) return null
  const pinGiven = /^\d{4,8}$/.test(pin)
  const ready = register !== undefined && (operator !== null || (staffMemberId !== '' && pinGiven))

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

      {operator ? (
        <p className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm text-foreground">
          <span>
            Taken by <span className="font-medium">{operator.name}</span>
          </span>
          <Button variant="link" size="sm" onClick={() => logOutOfDesk(unitId)} disabled={pay.isPending} className="h-auto p-0">
            Someone else
          </Button>
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Taken by"
            value={staffMemberId}
            onChange={setStaffMemberId}
            options={(staff.data ?? []).map((member) => ({ value: member.staffMemberId, label: member.name }))}
            placeholder={staff.isLoading ? 'Loading' : 'Choose your name'}
          />
          <Field label="PIN">
            {(control) => (
              <Input
                {...control}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
                className="max-md:h-11"
              />
            )}
          </Field>
          <p className="text-sm text-muted-foreground sm:col-span-2">The invoice carries the name and OIB of whoever takes the payment. The PIN is the one you use at a till.</p>
        </div>
      )}

      {registers.isSuccess && !register ? (
        <p role="alert" className="text-sm text-bad">
          This property has no register an invoice can be issued at. One is attached in the till's settings.
        </p>
      ) : null}
      {staff.isSuccess && staff.data.length === 0 && operator === null ? (
        <p role="alert" className="text-sm text-bad">
          Nobody is listed as working at this property, so nobody can take a payment. Staff are added in the organization's settings.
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
