import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { useCurrentContext, useOrg } from '@/core/context'
import { EmptyState, ErrorState, LoadingRegion, SkeletonRows } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { getBillSetup, saveBillSettings, type BillSetupView } from '@/data/repositories'
import { Field, Panel, SelectField, actionMessage, toNumber, useUnit } from '@/modules/shared'

import { MONEY_TYPED, useHotelSetup } from '../lib/setup'

/** What a select holds for "no tax class" and "no account": a select cannot hold an empty value. */
const NONE = 'none'

/** The company a unit belongs to: an outlet's is its unit's. */
function useCompanyId(): string | null {
  const org = useOrg()
  const { node } = useCurrentContext()
  let at: typeof node | undefined = node
  while (at && at.kind !== 'company') at = at.parentId ? org.byId.get(at.parentId) : undefined
  return at?.id ?? null
}

/**
 * What a guest's bill is worked out from: the tax class of a room night and
 * of each department a charge can go under, the tourist tax per person per
 * night, and the account the tourist tax is owed to. A tab of Rooms, **for
 * an owner only**: the tax classes and the accounts are the company's
 * ledger, which only an owner may read. Not in the original, which has no
 * such settings (decided with the user).
 *
 * The settings are saved whole. They are read whenever a bill is, so a
 * change applies to every bill not yet invoiced, the nights already stayed
 * included; the screen says so before anything is saved. Which rate a
 * service carries is the hotel's fact, set with its accountant: nothing
 * here suggests a rate.
 */
export function BillSettings() {
  const { unitId } = useUnit()
  const companyId = useCompanyId()
  const setup = useQuery({ queryKey: ['unit', unitId, 'bill-setup'], queryFn: () => getBillSetup(unitId, companyId ?? ''), enabled: companyId !== null })
  // The currency of a hotel that has saved no settings yet is the one its rooms are priced in.
  const hotel = useHotelSetup()

  if (setup.isPending || hotel.isPending) {
    return (
      <LoadingRegion label="Loading the bill settings" className="rounded-lg border border-border bg-surface">
        <SkeletonRows rows={5} />
      </LoadingRegion>
    )
  }
  if (setup.isError || !setup.data || hotel.isError || !hotel.data) {
    return <ErrorState title="The bill settings could not be loaded" message="Nothing was lost. Try again." onRetry={() => void Promise.all([setup.refetch(), hotel.refetch()])} />
  }
  if (!setup.data.taxClasses.some((taxClass) => taxClass.active)) {
    return (
      <EmptyState
        title="The company has no tax classes yet"
        description="A bill needs a tax class for the room nights and one for each department that is charged. Tax classes are kept in the company’s ledger, which has no screen yet: they are entered when the company is set up."
      />
    )
  }
  // The form starts from what is saved: it is made again when that changes.
  return <BillSettingsForm key={JSON.stringify(setup.data.settings)} setup={setup.data} currency={setup.data.currency ?? hotel.data.currency} />
}

const settingsSchema = z.object({
  roomTaxClassId: z.string().min(1, 'Choose the tax class of a room night.'),
  departments: z.record(z.string(), z.string()),
  summer: z.string().trim().regex(MONEY_TYPED, 'Enter the amount, such as 1.60; 0 when it is not charged.'),
  winter: z.string().trim().regex(MONEY_TYPED, 'Enter the amount, such as 1.10; 0 when it is not charged.'),
  accountId: z.string(),
})
type SettingsValues = z.infer<typeof settingsSchema>

function BillSettingsForm({ setup, currency }: { setup: BillSetupView; currency: string }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const saved = setup.settings
  const [failure, setFailure] = useState<string | null>(null)
  const form = useForm<SettingsValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      roomTaxClassId: saved?.roomTaxClassId ?? '',
      departments: Object.fromEntries(setup.departments.map((department) => [department.key, saved?.departmentTaxClasses[department.key] ?? NONE])),
      summer: saved ? saved.touristTaxSummer.toFixed(2) : '',
      winter: saved ? saved.touristTaxWinter.toFixed(2) : '',
      accountId: saved?.touristTaxAccountId ?? NONE,
    },
  })
  const errors = form.formState.errors
  const busy = form.formState.isSubmitting
  const [roomTaxClassId, departments, accountId] = useWatch({ control: form.control, name: ['roomTaxClassId', 'departments', 'accountId'] })

  // What is in use, and what is set although it no longer is: it is named, so that the form can show it.
  const taxClassOptions = (current: string | undefined) =>
    setup.taxClasses.filter((taxClass) => taxClass.active || taxClass.id === current).map((taxClass) => ({ value: taxClass.id, label: `${taxClass.name} · ${taxClass.rates}${taxClass.active ? '' : ' · no longer in use'}` }))
  const accountOptions = [
    { value: NONE, label: 'No account yet' },
    ...setup.accounts.map((account) => ({ value: account.id, label: account.label })),
    // An account set earlier that can no longer be posted to is not in the list: it is kept until another is chosen.
    ...(saved?.touristTaxAccountId && !setup.accounts.some((account) => account.id === saved.touristTaxAccountId) ? [{ value: saved.touristTaxAccountId, label: 'An account that is no longer in use' }] : []),
  ]

  const submit = form.handleSubmit(async (values) => {
    setFailure(null)
    try {
      await saveBillSettings(
        unitId,
        {
          roomTaxClassId: values.roomTaxClassId,
          departmentTaxClasses: Object.fromEntries(setup.departments.map((department) => [department.key, values.departments[department.key] === NONE ? null : (values.departments[department.key] ?? null)])),
          touristTaxSummer: toNumber(values.summer),
          touristTaxWinter: toNumber(values.winter),
          touristTaxAccountId: values.accountId === NONE ? null : values.accountId,
        },
        currency,
      )
      // Every bill is worked out from these.
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      toast.success('The bill settings are saved. Every bill not yet paid follows them.')
    } catch (error) {
      setFailure(actionMessage(error))
    }
  })

  return (
    <form data-slot="bill-settings" onSubmit={(event) => void submit(event)} noValidate className="space-y-4">
      <div role="note" className="rounded-lg border border-border bg-surface p-4 text-sm text-foreground">
        <p className="font-medium">A change here applies to every bill that is not yet paid, the nights already stayed included.</p>
        <p className="mt-1 text-muted-foreground">
          A bill is worked out each time it is read, so the tourist tax and the VAT of an open bill follow what is set now. An invoice already issued keeps what it was issued with. Which rate a service carries is for the hotel’s accountant to say.
        </p>
        {saved ? null : <p className="mt-1 text-muted-foreground">Nothing is saved yet: until it is, no guest’s bill can be shown or charged to.</p>}
      </div>

      <Panel title="VAT" description="The tax class of a room night, and of each department a charge can be added under. A department without one cannot be charged.">
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Room nights"
            value={roomTaxClassId}
            onChange={(value) => form.setValue('roomTaxClassId', value, { shouldValidate: form.formState.isSubmitted, shouldDirty: true })}
            options={taxClassOptions(saved?.roomTaxClassId)}
            error={errors.roomTaxClassId?.message}
          />
          {setup.departments.map((department) => (
            <SelectField
              key={department.key}
              label={department.label}
              value={departments[department.key] ?? NONE}
              onChange={(value) => form.setValue(`departments.${department.key}`, value, { shouldDirty: true })}
              options={[{ value: NONE, label: 'Not charged' }, ...taxClassOptions(saved?.departmentTaxClasses[department.key] ?? undefined)]}
            />
          ))}
        </div>
      </Panel>

      <Panel title="Tourist tax" description={`Per person per night, in ${currency}. It carries no VAT and is not the hotel’s revenue: it is owed on to the account named here. A child under 12 pays nothing and a guest from 12 to 17 pays half.`}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="1 April to 30 September" error={errors.summer?.message}>
            {(control) => <Input {...control} inputMode="decimal" autoComplete="off" className="max-md:h-11" {...form.register('summer')} />}
          </Field>
          <Field label="1 October to 31 March" error={errors.winter?.message}>
            {(control) => <Input {...control} inputMode="decimal" autoComplete="off" className="max-md:h-11" {...form.register('winter')} />}
          </Field>
          <SelectField
            label="Account it is owed to"
            value={accountId}
            onChange={(value) => form.setValue('accountId', value, { shouldDirty: true })}
            options={accountOptions}
            hint="A liability account of the company. Without one, a bill with tourist tax on it cannot be invoiced."
          />
        </div>
      </Panel>

      {failure ? (
        <p role="alert" className="text-sm text-bad">
          {failure}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy} className="max-md:h-11 max-md:w-full">
          {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
          Save bill settings
        </Button>
      </div>
    </form>
  )
}
