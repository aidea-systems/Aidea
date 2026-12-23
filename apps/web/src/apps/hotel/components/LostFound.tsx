import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PackageSearch } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatDate, formatDateTime } from '@/core/format'
import { DataTable, RecordDrawer, StatusChip, SummaryFacts, type DataTableColumn, type Tone } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { closeFoundItem, FOUND_ITEM_LIMITS, listFoundItems, listMaintenanceRooms, registerFoundItem, updateFoundItem, type FoundItemOutcome, type FoundItemStatus, type FoundItemView } from '@/data/repositories'
import { Field, FormDialog, SelectField, loadError, statusOf, useRecordParam, useUnit } from '@/modules/shared'

const PUBLIC_AREA = 'none'
const DEFAULT_STORAGE = 'Housekeeping office'

const STATUS: Record<FoundItemStatus, { label: string; tone: Tone }> = {
  stored: { label: 'Kept', tone: 'warn' },
  returned: { label: 'Returned', tone: 'good' },
  'handed-over': { label: 'With the police', tone: 'neutral' },
  disposed: { label: 'Disposed of', tone: 'neutral' },
}

type Place = { id: string; number: string }

/**
 * Lost and found: the original's list, on two screens. In the original only
 * housekeeping's supervisors have it; here the Front desk has it too, because
 * the reception answers the phone when a guest has left something behind
 * (ADR 0024, "Lost and found"; decided with the user).
 *
 * Not the original's either: the stay that last left the room, with a link to
 * it; a third ending, the police; a note that says to whom an item went; and
 * correcting what an item is called or where it is kept. An item opens in a
 * drawer, where the original ends it with a button in its row.
 */
export function LostFound({ canEdit }: { canEdit: boolean }) {
  const { unitId } = useUnit()
  const [itemId, setItem] = useRecordParam('item')
  const [finding, setFinding] = useState(false)
  const items = useQuery({ queryKey: ['unit', unitId, 'found-items'], queryFn: () => listFoundItems(unitId) })
  const columns: DataTableColumn<FoundItemView>[] = [
    { id: 'found', header: 'Found', sortValue: (item) => item.foundAt, cell: (item) => formatDateTime(item.foundAt) },
    { id: 'item', header: 'Item', sortValue: (item) => item.description, cell: (item) => <span className="font-medium text-foreground">{item.description}</span> },
    { id: 'room', header: 'Room', hideOnPhone: true, sortValue: (item) => item.roomNumber ?? '', cell: (item) => item.roomNumber ?? 'Public area' },
    { id: 'stay', header: 'Last stay in the room', hideOnPhone: true, sortValue: (item) => item.lastStay?.code ?? '', cell: (item) => lastStayOf(item) ?? '—' },
    { id: 'storage', header: 'Kept in', hideOnPhone: true, sortValue: (item) => item.storage, cell: (item) => item.storage },
    { id: 'status', header: 'Status', sortValue: (item) => item.status, cell: (item) => <StatusChip tone={STATUS[item.status].tone} label={STATUS[item.status].label} /> },
  ]
  return (
    <div data-slot="lost-found" className="space-y-3">
      {canEdit ? (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setFinding(true)} className="max-md:h-11">
            <PackageSearch aria-hidden />
            Register a found item
          </Button>
        </div>
      ) : null}
      <DataTable
        label="Lost and found"
        rows={items.data ?? []}
        columns={columns}
        getRowId={(item) => item.id}
        onRowClick={(item) => setItem(item.id)}
        searchText={(item) => `${item.description} ${item.roomNumber ?? ''} ${item.lastStay?.code ?? ''} ${item.finder} ${item.storage}`}
        searchPlaceholder="Search lost property"
        filters={[{ id: 'status', label: 'Status', options: (Object.keys(STATUS) as FoundItemStatus[]).map((value) => ({ value, label: STATUS[value].label })), matches: (item, value) => item.status === value }]}
        initialSort={{ columnId: 'found', direction: 'desc' }}
        pageSize={10}
        status={statusOf(items)}
        error={loadError('Lost and found', items)}
        empty={{ title: 'Nothing in lost and found', description: 'An item a guest left behind is registered here by whoever finds it.' }}
      />
      <ItemDrawer key={itemId ?? 'none'} item={items.data?.find((item) => item.id === itemId)} open={itemId !== null} loading={items.isPending} canEdit={canEdit} onClose={() => setItem(null)} />
      {canEdit ? <FoundItemDialog open={finding} onOpenChange={setFinding} /> : null}
    </div>
  )
}

/** "R-00369, left 23 Dec 2026". A guest who was moved to another room has not left the house. */
function lastStayOf(item: FoundItemView): string | undefined {
  if (!item.lastStay) return undefined
  return `${item.lastStay.code}, ${item.lastStay.checkedOutAt ? `left ${formatDate(item.lastStay.checkedOutAt)}` : 'moved to another room'}`
}

const ENDINGS: Record<FoundItemOutcome, { button: string; title: string; description: string; label: string; hint: string; done: string }> = {
  returned: {
    button: 'Returned',
    title: 'Return to its owner',
    description: 'The item leaves the list of what is kept. This cannot be undone.',
    label: 'Who took it, or how it was sent',
    hint: 'Collected in person, posted on the 23rd: what to answer if someone asks later.',
    done: 'returned to its owner',
  },
  'handed-over': {
    button: 'Hand to the police',
    title: 'Hand over to the police',
    description: 'For something whose owner cannot be reached. This cannot be undone.',
    label: 'Which station, and any reference',
    hint: 'The owner is sent there if they ask.',
    done: 'handed over to the police',
  },
  disposed: {
    button: 'Dispose',
    title: 'Dispose of the item',
    description: 'Only for things of no value: anything else belongs to its owner, or to the police when the owner cannot be reached. This cannot be undone.',
    label: 'Note',
    hint: 'Optional.',
    done: 'disposed of',
  },
}

function ItemDrawer({ item, open, loading, canEdit, onClose }: { item: FoundItemView | undefined; open: boolean; loading: boolean; canEdit: boolean; onClose: () => void }) {
  const { linkTo } = useUnit()
  const [ending, setEnding] = useState<FoundItemOutcome | null>(null)
  const [editing, setEditing] = useState(false)
  const stayHref = item?.lastStay ? linkTo('reservations', { record: item.lastStay.reservationId }) : null
  const stay = item ? lastStayOf(item) : undefined
  const kept = item?.status === 'stored'
  return (
    <>
      <RecordDrawer
        open={open}
        onOpenChange={(next) => (next ? undefined : onClose())}
        title={item?.description ?? 'Found item'}
        subtitle={item ? `Found ${formatDateTime(item.foundAt)}` : undefined}
        chip={item ? <StatusChip tone={STATUS[item.status].tone} label={STATUS[item.status].label} /> : undefined}
        status={loading ? 'loading' : item ? 'ready' : 'empty'}
        empty={{ title: 'Item not found', description: 'It may have ended more than ninety days ago.' }}
        summary={
          item ? (
            <div className="space-y-4">
              <SummaryFacts
                facts={[
                  { label: 'Where', value: item.roomNumber ? `Room ${item.roomNumber}` : 'Public area' },
                  { label: 'Kept in', value: item.storage },
                  { label: 'Registered by', value: item.finder },
                  ...(item.closed ? [{ label: STATUS[item.status].label, value: `${formatDate(item.closed.at)} · ${item.closed.by}` }] : []),
                ]}
              />
              {item.closed?.note ? <p className="text-base break-words text-foreground">{item.closed.note}</p> : null}
              {stay ? (
                <div data-slot="last-stay" className="space-y-1 border-t border-border pt-4">
                  <h3 className="text-sm font-medium text-foreground">Last stay in the room</h3>
                  <p className="text-base text-foreground">{stay}</p>
                  <p className="text-sm text-muted-foreground">It may be theirs, or have been there longer. The stay has the guest's phone and e-mail.</p>
                  {stayHref ? (
                    <Link to={stayHref} className="inline-flex items-center text-sm font-medium text-primary hover:underline max-md:min-h-11">
                      Open the stay
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : undefined
        }
        actions={
          item && kept && canEdit ? (
            <div className="flex flex-wrap gap-2">
              {(Object.keys(ENDINGS) as FoundItemOutcome[]).map((outcome) => (
                <Button key={outcome} variant={outcome === 'returned' ? 'default' : 'outline'} onClick={() => setEnding(outcome)} className="max-md:h-11">
                  {ENDINGS[outcome].button}
                </Button>
              ))}
              <Button variant="ghost" onClick={() => setEditing(true)} className="max-md:h-11">
                Edit
              </Button>
            </div>
          ) : undefined
        }
      />
      {item && ending ? <EndItemDialog item={item} outcome={ending} onClose={() => setEnding(null)} /> : null}
      {item && editing ? <EditItemDialog item={item} onClose={() => setEditing(false)} /> : null}
    </>
  )
}

function EndItemDialog({ item, outcome, onClose }: { item: FoundItemView; outcome: FoundItemOutcome; onClose: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const words = ENDINGS[outcome]
  const note = z.string().trim().max(FOUND_ITEM_LIMITS.note, `Keep it under ${FOUND_ITEM_LIMITS.note} characters.`)
  const schema = z.object({ note: outcome === 'disposed' ? note : note.min(1, 'Say who took it, or how it was sent.') })
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { note: '' } })
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={words.title}
      description={words.description}
      submitLabel={words.button}
      form={form}
      onSubmit={async (values) => {
        await closeFoundItem(unitId, item.id, outcome, values.note)
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'found-items'] })
        toast.success(`${item.description} ${words.done}`)
      }}
    >
      <Field label={words.label} error={form.formState.errors.note?.message} hint={words.hint}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('note')} />}
      </Field>
    </FormDialog>
  )
}

const wordsSchema = z.object({
  description: z.string().trim().min(1, 'Describe what was found.').max(FOUND_ITEM_LIMITS.description, `Keep it under ${FOUND_ITEM_LIMITS.description} characters.`),
  storage: z.string().trim().min(1, 'Say where it is kept.').max(FOUND_ITEM_LIMITS.storage, `Keep it under ${FOUND_ITEM_LIMITS.storage} characters.`),
})

function EditItemDialog({ item, onClose }: { item: FoundItemView; onClose: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const form = useForm<z.infer<typeof wordsSchema>>({ resolver: zodResolver(wordsSchema), defaultValues: { description: item.description, storage: item.storage } })
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title="Edit the item"
      description="Where it was found, when and by whom stay as they are."
      submitLabel="Save"
      form={form}
      onSubmit={async (values) => {
        await updateFoundItem(unitId, item.id, values)
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'found-items'] })
        toast.success('Item changed')
      }}
    >
      <Field label="What was found" error={form.formState.errors.description?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('description')} />}
      </Field>
      <Field label="Kept in" error={form.formState.errors.storage?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('storage')} />}
      </Field>
    </FormDialog>
  )
}

const foundSchema = wordsSchema.extend({ roomId: z.string() })
type FoundValues = z.infer<typeof foundSchema>

/**
 * Whoever finds something registers it, with the room and where it is kept:
 * the original's form. `rooms` are the rooms offered when the reader may not
 * read every room of the property (a room attendant: her own of today);
 * without it, all of them. `roomId` is the room the form starts with.
 */
export function FoundItemDialog({ open, onOpenChange, roomId, rooms }: { open: boolean; onOpenChange: (open: boolean) => void; roomId?: string; rooms?: Place[] }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const every = useQuery({ queryKey: ['unit', unitId, 'maintenance-rooms'], queryFn: () => listMaintenanceRooms(unitId), enabled: open && rooms === undefined })
  const form = useForm<FoundValues>({ resolver: zodResolver(foundSchema), defaultValues: { description: '', roomId: roomId ?? PUBLIC_AREA, storage: DEFAULT_STORAGE } })
  const room = useWatch({ control: form.control, name: 'roomId' })
  // One id for as long as the form stays open: sent twice, it registers one item.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const offered: Place[] | undefined = rooms ?? every.data
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Register a found item"
      description="The item goes on the lost and found list until it is returned to its owner."
      submitLabel="Register item"
      form={form}
      onSubmit={async (values) => {
        const item = await registerFoundItem({ unitId, clientRequestId: requestId, description: values.description, storage: values.storage, ...(values.roomId === PUBLIC_AREA ? {} : { roomId: values.roomId }) })
        setRequestId(crypto.randomUUID())
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'found-items'] })
        toast.success(`${item.description} registered in lost and found`)
      }}
    >
      <Field label="What was found" error={form.formState.errors.description?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('description')} />}
      </Field>
      {/* Not shown until the rooms are here: a list opened while it loads stays empty. */}
      {offered ? (
        <SelectField label="Where" value={room} onChange={(value) => form.setValue('roomId', value)} options={[{ value: PUBLIC_AREA, label: 'Public area' }, ...offered.map((entry) => ({ value: entry.id, label: `Room ${entry.number}` }))]} />
      ) : null}
      <Field label="Kept in" error={form.formState.errors.storage?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('storage')} />}
      </Field>
    </FormDialog>
  )
}

/**
 * What was found in the room after this stay left it, in the stay's own
 * drawer: a guest who phones is found by name and the answer is here. Not
 * shown when nothing was found.
 */
export function StayFoundItems({ reservationId }: { reservationId: string }) {
  const { unitId, linkTo } = useUnit()
  const items = useQuery({ queryKey: ['unit', unitId, 'found-items', reservationId], queryFn: () => listFoundItems(unitId, { reservationId }) })
  if (!items.data || items.data.length === 0) return null
  return (
    <section data-slot="stay-found-items" className="grid gap-2 border-t border-border pt-4">
      <h3 className="text-sm font-medium text-foreground">Found in the room after this stay</h3>
      <ul className="divide-y divide-border">
        {items.data.map((item) => {
          const href = item.status === 'stored' ? linkTo('front-desk', { tab: 'lost-found', item: item.id }) : null
          return (
            <li key={item.id} className="flex items-start justify-between gap-3 py-2">
              <span className="min-w-0">
                {href ? (
                  <Link to={href} className="block truncate text-base font-medium text-primary hover:underline">
                    {item.description}
                  </Link>
                ) : (
                  <span className="block truncate text-base font-medium text-foreground">{item.description}</span>
                )}
                <span className="block text-sm text-muted-foreground">{item.closed ? [formatDate(item.closed.at), item.closed.note].filter(Boolean).join(' · ') : `Room ${item.roomNumber} · kept in ${item.storage}`}</span>
              </span>
              <StatusChip tone={STATUS[item.status].tone} label={STATUS[item.status].label} />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
