import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatMoney } from '@/core/format'
import { EmptyState, ErrorState, LoadingRegion, SkeletonRows, StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addRatePlan, adjustmentLabel, changeRatePlan, nightlyRateOf, setRatePlanActive, type RatePlanFields, type RatePlanSetupView, type RoomTypeSetupView } from '@/data/repositories'
import { Facts, Field, FormDialog, actionMessage, useUnit } from '@/modules/shared'

import { useHotelSetup } from '../lib/setup'

/** A change of the price in percent as it is typed: "22", "-12", "−12,5", "0". */
const PERCENT_TYPED = /^[+\-−]?\d{1,3}([.,]\d{1,2})?$/
const percentOf = (typed: string) => Number(typed.trim().replace('−', '-').replace(',', '.'))

/**
 * The hotel's rate plans: a tab of Rooms for whoever runs the hotel. Not in
 * the original, whose plans are generated (decided with the user).
 *
 * A plan changes the room type's price by a percentage, up or down, and may
 * say what the price includes. It is added, changed, and switched off or
 * back on; nothing is deleted. A change is for bookings made from now on: a
 * reservation keeps the price it was made at.
 */
export function RatePlans() {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const setup = useHotelSetup()
  const [form, setForm] = useState<{ plan?: RatePlanSetupView } | null>(null)
  // The booking form reads the plans.
  const changed = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })

  const switched = useMutation({
    mutationFn: (plan: RatePlanSetupView) => setRatePlanActive(unitId, plan.id, !plan.active),
    onSuccess: async (_done, plan) => {
      await changed()
      toast.success(plan.active ? `“${plan.name}” is switched off. Reservations made with it keep it.` : `“${plan.name}” is offered to new bookings again`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })

  const add = (
    <Button onClick={() => setForm({})} className="max-md:h-11">
      <Plus aria-hidden />
      Add rate plan
    </Button>
  )

  if (setup.isPending) {
    return (
      <LoadingRegion label="Loading rate plans" className="rounded-lg border border-border bg-surface">
        <SkeletonRows rows={4} />
      </LoadingRegion>
    )
  }
  if (setup.isError || !setup.data) return <ErrorState title="The rate plans could not be loaded" message="Nothing was lost. Try again." onRetry={() => void setup.refetch()} />

  const { ratePlans, roomTypes, nextOrder } = setup.data
  // A price to show what a plan does to: the first room type on offer.
  const example = roomTypes.find((type) => type.active)
  const offered = ratePlans.filter((plan) => plan.active)
  const off = ratePlans.filter((plan) => !plan.active)
  const dialog = form ? <RatePlanDialog key={form.plan?.id ?? 'new'} plan={form.plan} example={example} order={nextOrder.ratePlan} onClose={() => setForm(null)} onSaved={changed} /> : null

  if (ratePlans.length === 0) {
    return (
      <>
        <EmptyState title="No rate plans yet" description="A booking is made under a rate plan, such as a flexible rate or half board. A hotel with one price still needs one plan that leaves the price as it is." action={add} />
        {dialog}
      </>
    )
  }

  const row = (plan: RatePlanSetupView) => (
    <li key={plan.id} data-slot="rate-plan" data-active={plan.active} className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className={plan.active ? 'font-medium text-foreground' : 'font-medium text-muted-foreground'}>{plan.name}</p>
        <p className="text-sm text-muted-foreground">
          {adjustmentLabel(plan.adjustPct)}
          {example ? ` · ${example.name} ${formatMoney(nightlyRateOf(example.rate, plan.adjustPct))} a night` : ''}
          {plan.includes ? ` · ${plan.includes}` : ''}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {plan.active ? (
          <Button variant="outline" size="sm" onClick={() => setForm({ plan })} className="max-md:h-11">
            <Pencil aria-hidden />
            Change
          </Button>
        ) : (
          <StatusChip tone="neutral" label="Switched off" />
        )}
        <Button variant="outline" size="sm" disabled={switched.isPending} onClick={() => switched.mutate(plan)} className="max-md:h-11">
          {plan.active ? 'Switch off' : 'Switch on'}
        </Button>
      </div>
    </li>
  )

  return (
    <div data-slot="rate-plans" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">What a booking is made under. A plan changes the room type’s price by a percentage, and the price is fixed on the reservation when it is made.</p>
        {add}
      </div>
      {offered.length > 0 ? (
        <ul aria-label="Rate plans on offer" className="divide-y divide-border rounded-lg border border-border bg-surface">
          {offered.map(row)}
        </ul>
      ) : (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">Every rate plan is switched off, so nothing can be booked.</p>
      )}
      {off.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">Switched off</h3>
          <ul aria-label="Rate plans switched off" className="divide-y divide-border rounded-lg border border-border bg-surface">
            {off.map(row)}
          </ul>
        </section>
      ) : null}
      {dialog}
    </div>
  )
}

const planSchema = z.object({
  name: z.string().trim().min(1, 'Name the rate plan.').max(80, 'Keep it under 80 characters.'),
  adjust: z
    .string()
    .trim()
    .regex(PERCENT_TYPED, 'Enter a percentage, such as 22, -12 or 0.')
    .refine((value) => percentOf(value) >= -90 && percentOf(value) <= 300, 'Between 90% less and 300% more.'),
  includes: z.string().trim().max(200, 'Keep it under 200 characters.'),
})
type PlanValues = z.infer<typeof planSchema>

/** Adds a rate plan, or changes the one given. Mounted while it is open. */
function RatePlanDialog({ plan, example, order, onClose, onSaved }: { plan?: RatePlanSetupView; example?: RoomTypeSetupView; order: number; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { unitId } = useUnit()
  const form = useForm<PlanValues>({
    resolver: zodResolver(planSchema),
    defaultValues: plan ? { name: plan.name, adjust: String(plan.adjustPct), includes: plan.includes } : { name: '', adjust: '0', includes: '' },
  })
  const errors = form.formState.errors
  const adjust = useWatch({ control: form.control, name: 'adjust' })
  const typed = PERCENT_TYPED.test(adjust.trim()) ? percentOf(adjust) : undefined

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={plan ? 'Change rate plan' : 'Add rate plan'}
      description={plan ? 'Bookings made from now on follow what is set here. Reservations keep the price they were made at.' : 'New bookings are offered it at once, at the end of the list.'}
      submitLabel={plan ? 'Save changes' : 'Add rate plan'}
      form={form}
      onSubmit={async (values) => {
        const fields: RatePlanFields = { name: values.name, adjustPct: percentOf(values.adjust), includes: values.includes }
        if (plan) {
          // Only what was changed is sent.
          const changes: Partial<RatePlanFields> = {
            ...(fields.name === plan.name ? {} : { name: fields.name }),
            ...(fields.adjustPct === plan.adjustPct ? {} : { adjustPct: fields.adjustPct }),
            ...(fields.includes === plan.includes ? {} : { includes: fields.includes }),
          }
          if (Object.keys(changes).length > 0) await changeRatePlan(unitId, plan.id, changes)
          await onSaved()
          toast.success(`“${fields.name}” saved`)
        } else {
          // After the last one: the booking form lists the plans in this order.
          const made = await addRatePlan(unitId, fields, order)
          await onSaved()
          toast.success(`“${made.name}” added. The booking form offers it now.`)
        }
      }}
    >
      <Field label="Name" error={errors.name?.message} hint={plan ? undefined : 'As the reception will read it: “Half board”.'}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('name')} />}
      </Field>
      <Field label="Change of the price, in percent" error={errors.adjust?.message} hint="Against the room type’s price: 22 for 22% more, -12 for 12% less, 0 to leave it.">
        {(control) => <Input {...control} inputMode="text" autoComplete="off" className="max-md:h-11" {...form.register('adjust')} />}
      </Field>
      <Field label="What it includes" error={errors.includes?.message} hint="Optional, in a few words: “Breakfast and dinner”.">
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('includes')} />}
      </Field>
      {example && typed !== undefined ? <Facts facts={[{ label: example.name, value: `${formatMoney(example.rate)} becomes ${formatMoney(nightlyRateOf(example.rate, typed))} a night with VAT` }]} /> : null}
    </FormDialog>
  )
}
