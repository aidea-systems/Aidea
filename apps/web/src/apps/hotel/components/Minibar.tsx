import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Minus, Plus, Refrigerator } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { formatDateTime, formatTime } from '@/core/format'
import { StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/ui/dialog'
import { getMinibarRound, getStayMinibar, recordMinibar } from '@/data/repositories'
import { Panel, actionMessage, countOf, useUnit } from '@/modules/shared'

/** How often the rooms and a stay's last check are read again: a guest leaves, a colleague has looked. */
const REFRESH_MS = 10_000
/** The most of one item at once, as the server takes it. */
const MOST = 99

type Place = { id: string; number: string }

/**
 * What was used of a room's minibar: a tap for each piece. Not in the
 * original, whose checklist only says to record it on the guest's bill
 * (decided with the user; apps/api, ADR 0025). Nobody here is told whose
 * stay it is or what it comes to. Mounted while it is open.
 */
function MinibarDialog({ room, items, onClose, onRecorded }: { room: Place; items: { id: string; name: string }[]; onClose: () => void; onRecorded?: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const [counts, setCounts] = useState<Record<string, number>>({})
  // One id for as long as the window stays open: sent twice, it is recorded once.
  const [requestId] = useState(() => crypto.randomUUID())
  const pieces = Object.values(counts).reduce((sum, count) => sum + count, 0)
  const change = (id: string, by: number) => setCounts((was) => ({ ...was, [id]: Math.min(MOST, Math.max(0, (was[id] ?? 0) + by)) }))
  const save = useMutation({
    mutationFn: () => recordMinibar(unitId, { clientRequestId: requestId, roomId: room.id, used: items.flatMap(({ id }) => (counts[id] ? [{ itemId: id, quantity: counts[id] }] : [])) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      toast.success(pieces === 0 ? `Room ${room.number}: nothing used` : `Room ${room.number}: ${countOf(pieces, 'item')} recorded`)
      onClose()
      onRecorded?.()
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  return (
    <Dialog open onOpenChange={(next) => (next || save.isPending ? undefined : onClose())}>
      <DialogContent data-slot="minibar" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`Minibar, room ${room.number}`}</DialogTitle>
          <DialogDescription>Count what was used. It goes on the bill at once.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border">
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-base break-words text-foreground">{item.name}</span>
              <span className="flex shrink-0 items-center gap-2">
                <Button variant="outline" size="icon" onClick={() => change(item.id, -1)} disabled={!counts[item.id] || save.isPending} aria-label={`One ${item.name} less`} className="size-11">
                  <Minus aria-hidden />
                </Button>
                <span data-slot="count" aria-live="polite" className="w-6 text-center text-lg font-semibold text-foreground">
                  {counts[item.id] ?? 0}
                </span>
                <Button variant="outline" size="icon" onClick={() => change(item.id, 1)} disabled={save.isPending} aria-label={`One ${item.name} more`} className="size-11">
                  <Plus aria-hidden />
                </Button>
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending} className="max-md:h-11">
            Cancel
          </Button>
          {/* One button for both, so that "nothing" is never saved over a count by mistake. */}
          <Button onClick={() => save.mutate()} disabled={save.isPending} className="max-md:h-11">
            {pieces === 0 ? 'Nothing used' : `Save ${countOf(pieces, 'item')}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const useRound = (enabled = true) => {
  const { unitId } = useUnit()
  return useQuery({ queryKey: ['unit', unitId, 'minibar-round'], queryFn: () => getMinibarRound(unitId), refetchInterval: REFRESH_MS, enabled })
}

/** The rooms leaving today, on a room attendant's phone. Nothing is shown at a property without a minibar list, or on a day nobody leaves. */
export function MinibarRound() {
  const round = useRound()
  const [room, setRoom] = useState<Place | null>(null)
  if (!round.data || round.data.items.length === 0 || (round.data.rooms.length === 0 && !room)) return null
  const { rooms, items } = round.data
  const left = rooms.filter((entry) => !entry.checkedAt).length
  return (
    <>
      <Panel title="Minibars to check" description={left === 0 ? 'Every room leaving today is checked' : `${countOf(left, 'room')} leaving today, before the guest checks out`}>
        <ul className="space-y-2">
          {rooms.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => setRoom(entry)}
                data-slot="minibar-room"
                aria-label={`Minibar, room ${entry.number}, ${entry.checkedAt ? 'checked' : 'to check'}`}
                className="flex min-h-14 w-full items-center justify-between gap-3 rounded-md border border-border bg-surface px-4 py-2 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span className="text-lg font-semibold text-foreground">{`Room ${entry.number}`}</span>
                <StatusChip tone={entry.checkedAt ? 'good' : 'warn'} label={entry.checkedAt ? `Checked ${formatTime(entry.checkedAt)}` : 'To check'} size="sm" />
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      {room ? <MinibarDialog room={room} items={items} onClose={() => setRoom(null)} /> : null}
    </>
  )
}

/** For the room being cleaned: what is found once its guest has gone. */
export function MinibarButton({ room }: { room: Place }) {
  const round = useRound()
  const [open, setOpen] = useState(false)
  if (!round.data || round.data.items.length === 0) return null
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} className="h-11 w-full">
        <Refrigerator aria-hidden />
        Minibar
      </Button>
      {open ? <MinibarDialog room={room} items={round.data.items} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/**
 * Whether the minibar was checked, at check-out. It informs and never stops
 * a check-out. `canRecord` is for a guest who leaves today: the reception
 * can record it here too; `onRecorded` reads the bill again.
 */
export function StayMinibar({ reservationId, room, canRecord, onRecorded }: { reservationId: string; room: Place; canRecord: boolean; onRecorded: () => void }) {
  const { unitId } = useUnit()
  // Under a name of its own, so that a write does not hide the dialog it stands in.
  const stay = useQuery({ queryKey: ['stay-minibar', unitId, reservationId], queryFn: () => getStayMinibar(unitId, reservationId), refetchInterval: REFRESH_MS, gcTime: 0 })
  const round = useRound(canRecord)
  const [open, setOpen] = useState(false)
  if (!stay.data?.offered) return null
  const check = stay.data.lastCheck
  return (
    <div data-slot="stay-minibar" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
      <span className="text-base text-foreground">
        {check ? `Minibar checked ${formatDateTime(check.at)} by ${check.by}: ${check.pieces === 0 ? 'nothing used' : countOf(check.pieces, 'item')}` : 'Minibar not checked yet'}
      </span>
      {canRecord && round.data ? (
        <Button variant="outline" size="sm" onClick={() => setOpen(true)} className="max-md:h-11">
          Record minibar
        </Button>
      ) : null}
      {open && round.data ? <MinibarDialog room={room} items={round.data.items} onClose={() => setOpen(false)} onRecorded={onRecorded} /> : null}
    </div>
  )
}
