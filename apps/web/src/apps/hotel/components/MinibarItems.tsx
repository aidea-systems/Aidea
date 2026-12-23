import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatMoney } from '@/core/format'
import { EmptyState, ErrorState, LoadingRegion, SkeletonRows, StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addMinibarItem, changeMinibarItem, getBillSetup, listMinibarItems, setMinibarItemActive, setMinibarItemTaxClass, type BillSetupView, type MinibarItemView } from '@/data/repositories'
import { Field, FormDialog, SelectField, actionMessage, toNumber, useUnit } from '@/modules/shared'

import { MONEY_TYPED, useCompanyId, useHotelSetup } from '../lib/setup'

/** What the select holds for "the minibar's": a select cannot hold an empty value. */
const SHARED = 'shared'

/**
 * What the minibar offers: a tab of Rooms for whoever runs the hotel. Not in
 * the original (decided with the user). An item is added, changed, and
 * switched off or back on; nothing is deleted. A change moves nothing that is
 * on a bill already.
 *
 * `owner` may also give an item a tax class of its own: tax classes are the
 * company's, and only an owner may read them.
 */
export function MinibarItems({ owner }: { owner: boolean }) {
  const { unitId } = useUnit()
  const companyId = useCompanyId()
  const queryClient = useQueryClient()
  const [form, setForm] = useState<{ item?: MinibarItemView } | null>(null)
  const items = useQuery({ queryKey: ['unit', unitId, 'minibar-items'], queryFn: () => listMinibarItems(unitId) })
  const hotel = useHotelSetup()
  const bills = useQuery({ queryKey: ['unit', unitId, 'bill-setup'], queryFn: () => getBillSetup(unitId, companyId ?? ''), enabled: owner && companyId !== null })
  const changed = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const switched = useMutation({
    mutationFn: (item: MinibarItemView) => setMinibarItemActive(unitId, item.id, !item.active),
    onSuccess: async (_done, item) => {
      await changed()
      toast.success(item.active ? `“${item.name}” is no longer offered` : `“${item.name}” is offered again`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })

  if (items.isPending || hotel.isPending) {
    return (
      <LoadingRegion label="Loading the minibar" className="rounded-lg border border-border bg-surface">
        <SkeletonRows rows={4} />
      </LoadingRegion>
    )
  }
  if (items.isError || !hotel.data) return <ErrorState title="The minibar could not be loaded" message="Nothing was lost. Try again." onRetry={() => void Promise.all([items.refetch(), hotel.refetch()])} />

  const add = (
    <Button onClick={() => setForm({})} className="max-md:h-11">
      <Plus aria-hidden />
      Add item
    </Button>
  )
  const taxName = (id: string) => bills.data?.taxClasses.find((entry) => entry.id === id)?.name
  const row = (item: MinibarItemView) => {
    const tax = item.taxClassId ? taxName(item.taxClassId) : undefined
    return (
      <li key={item.id} data-slot="minibar-item" className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <p className={item.active ? 'font-medium text-foreground' : 'font-medium text-muted-foreground'}>{item.name}</p>
          <p className="text-sm text-muted-foreground">{`${formatMoney(item.price)} with VAT${tax ? ` · taxed as ${tax}` : ''}`}</p>
        </div>
        <div className="flex items-center gap-2">
          {item.active ? (
            <Button variant="outline" size="sm" onClick={() => setForm({ item })} aria-label={`Change ${item.name}`} className="max-md:h-11">
              <Pencil aria-hidden />
              Change
            </Button>
          ) : (
            <StatusChip tone="neutral" label="Switched off" />
          )}
          <Button variant="outline" size="sm" disabled={switched.isPending} onClick={() => switched.mutate(item)} aria-label={`Switch ${item.active ? 'off' : 'on'} ${item.name}`} className="max-md:h-11">
            {item.active ? 'Switch off' : 'Switch on'}
          </Button>
        </div>
      </li>
    )
  }
  const offered = items.data.filter((item) => item.active)
  const off = items.data.filter((item) => !item.active)
  return (
    <div data-slot="minibar-items" className="space-y-4">
      {items.data.length === 0 ? (
        <EmptyState title="No minibar list yet" description="Add what the minibar holds and what each costs. Housekeeping then records what a guest used from the phone, and it is on the bill at once." action={add} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">What housekeeping counts in a room. A change is for what is recorded from now on.</p>
            {add}
          </div>
          {offered.length > 0 ? (
            <ul aria-label="Minibar items on offer" className="divide-y divide-border rounded-lg border border-border bg-surface">
              {offered.map(row)}
            </ul>
          ) : (
            <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">Every item is switched off, so the minibar is not asked about.</p>
          )}
          {off.length > 0 ? (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">Switched off</h3>
              <ul aria-label="Minibar items switched off" className="divide-y divide-border rounded-lg border border-border bg-surface">
                {off.map(row)}
              </ul>
            </section>
          ) : null}
        </>
      )}
      {form ? <ItemDialog key={form.item?.id ?? 'new'} item={form.item} currency={hotel.data.currency} bills={bills.data} onClose={() => setForm(null)} onSaved={changed} /> : null}
    </div>
  )
}

const itemSchema = z.object({
  name: z.string().trim().min(1, 'Name the item.').max(60, 'Keep it under 60 characters.'),
  price: z
    .string()
    .trim()
    .regex(MONEY_TYPED, 'Enter a price, such as 4.50.')
    .refine((value) => toNumber(value) > 0, 'A price must be more than zero.'),
  taxClassId: z.string(),
})

function ItemDialog({ item, currency, bills, onClose, onSaved }: { item?: MinibarItemView; currency: string; bills?: BillSetupView; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { unitId } = useUnit()
  const form = useForm<z.infer<typeof itemSchema>>({
    resolver: zodResolver(itemSchema),
    defaultValues: { name: item?.name ?? '', price: item ? item.price.toFixed(2) : '', taxClassId: item?.taxClassId ?? SHARED },
  })
  const taxClassId = useWatch({ control: form.control, name: 'taxClassId' })
  const errors = form.formState.errors
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={item ? 'Change item' : 'Add item'}
      description={item ? 'What is on a bill already keeps its name and price.' : 'Housekeeping is offered it at once, at the end of the list.'}
      submitLabel={item ? 'Save changes' : 'Add item'}
      form={form}
      onSubmit={async (values) => {
        const price = toNumber(values.price)
        const saved = item ?? (await addMinibarItem(unitId, { name: values.name, price }, currency))
        const changes = { ...(values.name === saved.name ? {} : { name: values.name }), ...(price === saved.price ? {} : { price }) }
        if (Object.keys(changes).length > 0) await changeMinibarItem(unitId, saved.id, changes, currency)
        const own = values.taxClassId === SHARED ? null : values.taxClassId
        if (own !== saved.taxClassId) await setMinibarItemTaxClass(unitId, saved.id, own)
        await onSaved()
        toast.success(`“${values.name}” ${item ? 'saved' : 'added'}`)
      }}
    >
      <Field label="Name" error={errors.name?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('name')} />}
      </Field>
      <Field label={`Price, ${currency}`} error={errors.price?.message} hint="For one, with VAT.">
        {(control) => <Input {...control} inputMode="decimal" autoComplete="off" className="max-md:h-11" {...form.register('price')} />}
      </Field>
      {bills ? (
        <SelectField
          label="Taxed as"
          value={taxClassId}
          onChange={(value) => form.setValue('taxClassId', value)}
          options={[{ value: SHARED, label: 'The minibar, as in Bill settings' }, ...bills.taxClasses.filter((entry) => entry.active || entry.id === item?.taxClassId).map((entry) => ({ value: entry.id, label: `${entry.name} · ${entry.rates}` }))]}
          hint="Drinks and snacks can carry different rates. Which is right is for the accountant to say."
        />
      ) : null}
    </FormDialog>
  )
}
