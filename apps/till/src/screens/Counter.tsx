import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LogOut } from 'lucide-react'
import { useCallback, useState } from 'react'

import { Problem } from '@/components/Problem'
import { endStaffSession, getCurrentShift, getCurrentStaffSession } from '@/data/api'
import { describeProblem, isNoOpenShift, isStaffSessionEnded } from '@/data/errors'
import type { Receipt as ReceiptData, Shift } from '@/data/types'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { type DeviceRegister, type DeviceStaff, type DeviceVenue, useDevice } from '@/state/device'
import { text } from '@/text'

import { CloseShift, ShiftClosed } from './CloseShift'
import { OpenShift } from './OpenShift'
import { Receipt } from './Receipt'
import { Sale } from './Sale'

type View = { name: 'sale' } | { name: 'receipt'; receipt: ReceiptData } | { name: 'close' } | { name: 'closed'; shift: Shift }

/**
 * The till at work: someone is logged in at a register. What it shows depends
 * on the register's shift. No open shift: count the drawer in. An open one:
 * sell, look at the receipt just issued, or count the drawer out.
 *
 * Two answers of the server change the picture from anywhere, and every
 * screen below reports its failures here so they are handled in one place:
 * the log-in has ended (back to the PIN), and the shift is closed (back to
 * counting in), which happens when a colleague closed it from another tablet.
 */
export function Counter({ venue, register, staff }: { venue: DeviceVenue; register: DeviceRegister; staff: DeviceStaff }) {
  const queryClient = useQueryClient()
  const forgetStaff = useDevice((state) => state.logOut)
  const [view, setView] = useState<View>({ name: 'sale' })

  const shiftKey = ['shift', venue.id, register.id] as const
  const shift = useQuery({
    queryKey: shiftKey,
    // "No open shift" is an answer, not a failure.
    queryFn: async (): Promise<Shift | null> => {
      try {
        return await getCurrentShift(venue.id, register.id)
      } catch (error) {
        if (isNoOpenShift(error)) return null
        throw error
      }
    },
  })

  const react = useCallback(
    (error: unknown) => {
      if (isStaffSessionEnded(error)) forgetStaff()
      if (isNoOpenShift(error)) {
        setView({ name: 'sale' })
        void queryClient.invalidateQueries({ queryKey: ['shift', venue.id, register.id] })
      }
    },
    [forgetStaff, queryClient, venue.id, register.id],
  )

  // A session kept from before a reload is checked once against the server.
  // When it has ended, the tablet forgets it and asks for the PIN again.
  useQuery({
    queryKey: ['staff-session', venue.id, staff.staffMemberId],
    queryFn: async () => {
      try {
        return await getCurrentStaffSession(venue.id, staff.token)
      } catch (error) {
        react(error)
        throw error
      }
    },
    retry: false,
    staleTime: 5 * 60_000,
  })

  const logOut = () => {
    // Told to the server, but not waited for: the tablet is free for the next person at once.
    void endStaffSession(venue.id, staff.token).catch(() => undefined)
    forgetStaff()
  }
  const refreshShift = () => queryClient.invalidateQueries({ queryKey: shiftKey })

  let body
  if (shift.isPending) {
    body = (
      <div className="p-4">
        <Skeleton className="h-40 w-full" />
      </div>
    )
  } else if (shift.isError) {
    body = (
      <div className="mx-auto w-full max-w-md space-y-3 p-4">
        <Problem message={describeProblem(shift.error)} />
        <Button variant="outline" size="touch" onClick={() => void shift.refetch()}>
          {text.retry}
        </Button>
      </div>
    )
  } else if (view.name === 'closed') {
    body = <ShiftClosed shift={view.shift} onStartNext={() => setView({ name: 'sale' })} onLogOut={logOut} />
  } else if (shift.data === null) {
    return <OpenShift venue={venue} register={register} staff={staff} onOpened={() => void refreshShift()} onFailure={react} onLogOut={logOut} />
  } else if (view.name === 'receipt') {
    body = <Receipt receipt={view.receipt} onNext={() => setView({ name: 'sale' })} />
  } else if (view.name === 'close') {
    body = (
      <CloseShift
        venue={venue}
        staff={staff}
        shift={shift.data}
        onCancel={() => setView({ name: 'sale' })}
        onFailure={react}
        onClosed={(closed) => {
          // Show what was closed first; the register then has no open shift.
          setView({ name: 'closed', shift: closed })
          void refreshShift()
        }}
      />
    )
  } else {
    body = <Sale venue={venue} register={register} staff={staff} onReceipt={(receipt) => setView({ name: 'receipt', receipt })} onFailure={react} />
  }

  const selling = view.name === 'sale' && shift.data !== null && shift.data !== undefined
  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex items-center gap-3 border-b border-border bg-surface px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-foreground">{venue.name}</p>
          <p className="truncate text-sm text-muted-foreground" data-slot="who">
            {register.name} · {staff.name}
          </p>
        </div>
        {selling ? (
          <Button
            variant="outline"
            size="touch"
            onClick={() => {
              // The figures on the closing screen are the ones of this moment.
              void refreshShift().then(() => setView({ name: 'close' }))
            }}
          >
            {text.menu.closeShift}
          </Button>
        ) : null}
        <Button variant="ghost" size="touch" onClick={logOut}>
          <LogOut aria-hidden />
          {text.menu.logOut}
        </Button>
      </header>
      {body}
    </div>
  )
}
