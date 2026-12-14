import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { format, isValid, parse } from 'date-fns'
import { UserPlus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatDate } from '@/core/format'
import { EmptyState, ErrorState, SkeletonRows, StatusChip, type Tone } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import {
  DOCUMENT_TYPE_LABELS,
  TAX_EXEMPTION_LABELS,
  addStayGuest,
  getGuestOptions,
  listStayGuests,
  removeStayGuest,
  reportStayGuests,
  updateStayGuest,
  type GuestOptionsView,
  type GuestReportView,
  type StayGuestInput,
  type StayGuestView,
} from '@/data/repositories'
import { Field, FormDialog, SelectField, actionMessage, useUnit } from '@/modules/shared'

/**
 * The guests of a stay: the people who sleep in the hotel on a reservation,
 * entered from their identity documents (apps/api, ADR 0027). The law asks a
 * hotel to record each of them and to report them within a day of arrival,
 * and the tourist tax is owed per person.
 *
 * Not in the original, which has a guest's name on a reservation and nothing
 * about who came. Decided with the user.
 *
 * Everything here is personal data. It is read when this opens and kept no
 * longer than the screen needs it; nothing is written to the browser.
 */
export function StayGuests({ reservationId, canEdit }: { reservationId: string; canEdit: boolean }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const key = ['unit', unitId, 'hotel-reservation', reservationId, 'guests']
  const query = useQuery({ queryKey: key, queryFn: () => listStayGuests(unitId, reservationId), gcTime: 0 })
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<StayGuestView | null>(null)
  // A guest entered or taken off changes the tourist tax on the bill and the list of stays to register.
  const changed = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const remove = useMutation({
    mutationFn: (guest: StayGuestView) => removeStayGuest(unitId, reservationId, guest.id),
    onSuccess: async (_done, guest) => {
      await changed()
      toast.success(`${guest.name} was taken off this stay`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  const view = query.data
  const resend = useMutation({
    mutationFn: () => reportStayGuests(unitId, reservationId),
    onSuccess: async (after) => {
      await changed()
      const held = after.guests.filter((guest) => guest.arrivalReport.status === 'pending' || guest.departureReport.status === 'pending').length
      if (held === 0) toast.success('Every report went through, to the simulated register')
      else toast.error(`${held === 1 ? 'One guest is' : `${held} guests are`} still not reported. The reason is under each name.`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  const anyPending = (view?.guests ?? []).some((guest) => guest.arrivalReport.status === 'pending' || guest.departureReport.status === 'pending')

  return (
    <section data-slot="stay-guests" className="grid gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-foreground">Guests</h3>
          {view ? (
            <p className="text-sm text-muted-foreground">
              {view.missing === 0 ? `All ${view.expected} entered` : `${view.guests.length} of ${view.expected} entered. Each is entered from their identity document, within a day of arrival.`}
            </p>
          ) : null}
        </div>
        {canEdit ? (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <UserPlus aria-hidden />
            Add guest
          </Button>
        ) : null}
      </div>

      {query.isPending ? (
        <SkeletonRows rows={2} />
      ) : query.isError ? (
        <ErrorState title="The guests could not be loaded" message="Nothing was lost. Try again." onRetry={() => void query.refetch()} />
      ) : view && view.guests.length === 0 ? (
        <EmptyState size="sm" title="Nobody is entered yet" description="A guest shows their identity card or passport and the particulars are typed in. No copy of the document is taken." />
      ) : (
        <ul className="divide-y divide-border">
          {(view?.guests ?? []).map((guest) => (
            <li key={guest.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-base font-medium text-foreground">{guest.name}</p>
                <p className="text-sm text-muted-foreground">
                  Born {formatDate(guest.dateOfBirth)} · {guest.citizenship} · {DOCUMENT_TYPE_LABELS[guest.documentType] ?? guest.documentType}
                  {guest.documentNumber ? '' : ', number erased'}
                </p>
                {guest.taxExemption ? <p className="text-sm text-muted-foreground">No tourist tax: {TAX_EXEMPTION_LABELS[guest.taxExemption] ?? guest.taxExemption}</p> : null}
                <ReportLine guest={guest} />
              </div>
              {canEdit ? (
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(guest)}>
                    Edit
                  </Button>
                  <Button variant="ghost" size="sm" disabled={remove.isPending} onClick={() => remove.mutate(guest)}>
                    Remove
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {(view?.guests.length ?? 0) > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* While only the simulator exists, every report here reached nobody. */}
          <p data-slot="registration-simulated" className="text-sm text-muted-foreground">
            Simulated: nothing is sent to eVisitor. Register these guests there as well until it is connected.
          </p>
          {canEdit && anyPending ? (
            <Button variant="outline" size="sm" disabled={resend.isPending} onClick={() => resend.mutate()}>
              Send again
            </Button>
          ) : null}
        </div>
      ) : null}

      {canEdit ? (
        <>
          <GuestDialog key="new" open={adding} onOpenChange={setAdding} reservationId={reservationId} onDone={changed} />
          <GuestDialog key={editing?.id ?? 'edit'} open={editing !== null} onOpenChange={(open) => (open ? undefined : setEditing(null))} reservationId={reservationId} guest={editing ?? undefined} onDone={changed} />
        </>
      ) : null}
    </section>
  )
}

const WIRE_DAY = 'yyyy-MM-dd'
const BY_AGE = 'by-age'

const guestSchema = z.object({
  givenName: z.string().trim().min(1, 'Enter the given name.').max(80, 'Keep it under 80 characters.'),
  surname: z.string().trim().min(1, 'Enter the surname.').max(80, 'Keep it under 80 characters.'),
  sex: z.string().min(1, 'Choose one.'),
  // The browser's date field gives YYYY-MM-DD or nothing.
  dateOfBirth: z.string().refine((value) => isValid(parse(value, WIRE_DAY, new Date())), 'Enter the date of birth.'),
  citizenship: z.string().min(1, 'Choose the citizenship.'),
  countryOfBirth: z.string().min(1, 'Choose the country of birth.'),
  cityOfBirth: z.string().trim().min(1, 'Enter the town of birth.').max(100, 'Keep it under 100 characters.'),
  countryOfResidence: z.string().min(1, 'Choose the country they live in.'),
  cityOfResidence: z.string().trim().min(1, 'Enter the town they live in.').max(100, 'Keep it under 100 characters.'),
  residenceAddress: z.string().trim().max(200, 'Keep it under 200 characters.'),
  documentType: z.string().min(1, 'Choose the kind of document.'),
  documentNumber: z.string().trim().max(40, 'Keep it under 40 characters.'),
  taxExemption: z.string(),
})
type GuestForm = z.infer<typeof guestSchema>

const EMPTY: GuestForm = {
  givenName: '',
  surname: '',
  sex: '',
  dateOfBirth: '',
  citizenship: '',
  countryOfBirth: '',
  cityOfBirth: '',
  countryOfResidence: '',
  cityOfResidence: '',
  residenceAddress: '',
  documentType: '',
  documentNumber: '',
  taxExemption: BY_AGE,
}

const formOf = (guest: StayGuestView): GuestForm => ({
  givenName: guest.givenName,
  surname: guest.surname,
  sex: guest.sex,
  dateOfBirth: format(guest.dateOfBirth, WIRE_DAY),
  citizenship: guest.citizenship,
  countryOfBirth: guest.countryOfBirth,
  cityOfBirth: guest.cityOfBirth,
  countryOfResidence: guest.countryOfResidence,
  cityOfResidence: guest.cityOfResidence,
  residenceAddress: guest.residenceAddress ?? '',
  documentType: guest.documentType,
  documentNumber: guest.documentNumber ?? '',
  taxExemption: guest.taxExemption ?? BY_AGE,
})

const inputOf = (values: GuestForm): StayGuestInput => ({
  givenName: values.givenName,
  surname: values.surname,
  sex: values.sex,
  dateOfBirth: parse(values.dateOfBirth, WIRE_DAY, new Date()),
  citizenship: values.citizenship,
  countryOfBirth: values.countryOfBirth,
  cityOfBirth: values.cityOfBirth,
  countryOfResidence: values.countryOfResidence,
  cityOfResidence: values.cityOfResidence,
  residenceAddress: values.residenceAddress === '' ? null : values.residenceAddress,
  documentType: values.documentType,
  documentNumber: values.documentNumber,
  taxExemption: values.taxExemption === BY_AGE ? null : values.taxExemption,
})

const NO_OPTIONS: GuestOptionsView = { countries: [], documentTypes: [], taxExemptions: [] }

/** Enter a guest, or correct one. The same form: a correction sends everything again. */
function GuestDialog({ open, onOpenChange, reservationId, guest, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; reservationId: string; guest?: StayGuestView; onDone: () => Promise<void> }) {
  const { unitId } = useUnit()
  const options = useQuery({ queryKey: ['unit', unitId, 'guest-options'], queryFn: () => getGuestOptions(unitId), enabled: open, staleTime: Infinity })
  const { countries, documentTypes, taxExemptions } = options.data ?? NO_OPTIONS
  const form = useForm<GuestForm>({ resolver: zodResolver(guestSchema), defaultValues: guest ? formOf(guest) : EMPTY })
  const [sex, citizenship, countryOfBirth, countryOfResidence, documentType, taxExemption] = useWatch({ control: form.control, name: ['sex', 'citizenship', 'countryOfBirth', 'countryOfResidence', 'documentType', 'taxExemption'] })
  const errors = form.formState.errors
  // The number of a guest whose departure was reported is gone, and is not asked for again.
  const numberErased = guest !== undefined && guest.documentNumber === undefined
  const set = (name: keyof GuestForm) => (value: string) => form.setValue(name, value, { shouldValidate: form.formState.isSubmitted })
  const countryOptions = countries.map((country) => ({ value: country.code, label: country.name }))
  // Most people were born and live where they are citizens: the first choice fills the two others while they are empty.
  const setCitizenship = (value: string) => {
    set('citizenship')(value)
    if (form.getValues('countryOfBirth') === '') set('countryOfBirth')(value)
    if (form.getValues('countryOfResidence') === '') set('countryOfResidence')(value)
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={guest ? `Correct ${guest.name}` : 'Add a guest'}
      description="Typed in from the identity card or passport the guest shows. No copy of the document is taken."
      submitLabel={guest ? 'Save' : 'Add guest'}
      form={form}
      onSubmit={async (values) => {
        if (!numberErased && values.documentNumber === '') {
          form.setError('documentNumber', { message: 'Enter the number of the document.' })
          throw new Error('The document number is missing.')
        }
        const input = inputOf(values)
        if (guest) await updateStayGuest(unitId, reservationId, guest.id, input, numberErased)
        else await addStayGuest(unitId, reservationId, input)
        await onDone()
        toast.success(guest ? `${input.givenName} ${input.surname} corrected` : `${input.givenName} ${input.surname} entered`)
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Given name" error={errors.givenName?.message}>
          {(control) => <Input {...control} autoComplete="off" {...form.register('givenName')} />}
        </Field>
        <Field label="Surname" error={errors.surname?.message}>
          {(control) => <Input {...control} autoComplete="off" {...form.register('surname')} />}
        </Field>
        <SelectField
          label="Sex"
          value={sex}
          onChange={set('sex')}
          options={[
            { value: 'female', label: 'Female' },
            { value: 'male', label: 'Male' },
          ]}
          error={errors.sex?.message}
        />
        <Field label="Date of birth" error={errors.dateOfBirth?.message}>
          {(control) => <Input {...control} type="date" {...form.register('dateOfBirth')} />}
        </Field>
      </div>
      <SelectField label="Citizenship" value={citizenship} onChange={setCitizenship} options={countryOptions} error={errors.citizenship?.message} placeholder={options.isPending ? 'Loading the countries…' : 'Choose'} />
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Country of birth" value={countryOfBirth} onChange={set('countryOfBirth')} options={countryOptions} error={errors.countryOfBirth?.message} />
        <Field label="Town of birth" error={errors.cityOfBirth?.message}>
          {(control) => <Input {...control} autoComplete="off" {...form.register('cityOfBirth')} />}
        </Field>
        <SelectField label="Lives in" value={countryOfResidence} onChange={set('countryOfResidence')} options={countryOptions} error={errors.countryOfResidence?.message} />
        <Field label="Town they live in" error={errors.cityOfResidence?.message}>
          {(control) => <Input {...control} autoComplete="off" {...form.register('cityOfResidence')} />}
        </Field>
      </div>
      <Field label="Street and number" error={errors.residenceAddress?.message} hint="Optional.">
        {(control) => <Input {...control} autoComplete="off" {...form.register('residenceAddress')} />}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Document" value={documentType} onChange={set('documentType')} options={documentTypes} error={errors.documentType?.message} />
        {numberErased ? (
          <Field label="Document number" hint="Erased after the departure was reported.">
            {(control) => <Input {...control} disabled value="" readOnly />}
          </Field>
        ) : (
          <Field label="Document number" error={errors.documentNumber?.message}>
            {(control) => <Input {...control} autoComplete="off" {...form.register('documentNumber')} />}
          </Field>
        )}
      </div>
      <SelectField
        label="Tourist tax"
        value={taxExemption}
        onChange={set('taxExemption')}
        options={[{ value: BY_AGE, label: 'By age: full, half from 12 to 17, none under 12' }, ...taxExemptions.map((entry) => ({ value: entry.value, label: `None: ${entry.label.charAt(0).toLowerCase()}${entry.label.slice(1)}` }))]}
        hint="An exemption is shown on the invoice with its basis. The guest proves it with a document."
      />
    </FormDialog>
  )
}

const REPORT: Record<GuestReportView['status'], { label: string; tone: Tone }> = {
  'not-due': { label: 'Not due', tone: 'neutral' },
  pending: { label: 'Not reported', tone: 'warn' },
  accepted: { label: 'Reported', tone: 'good' },
}

/** Where a guest's arrival and departure reports stand, with the reason when one is held up. */
function ReportLine({ guest }: { guest: StayGuestView }) {
  const { arrivalReport: arrival, departureReport: departure } = guest
  if (arrival.status === 'not-due') return <p className="text-sm text-muted-foreground">Reported at check-in.</p>
  const held = [arrival, departure].find((report) => report.status === 'pending' && report.error)
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusChip label={`Arrival: ${REPORT[arrival.status].label.toLowerCase()}`} tone={REPORT[arrival.status].tone} />
        {departure.status === 'not-due' ? null : <StatusChip label={`Departure: ${REPORT[departure.status].label.toLowerCase()}`} tone={REPORT[departure.status].tone} />}
      </div>
      {held?.error ? <p className="text-sm text-bad">{held.error}</p> : null}
    </div>
  )
}
