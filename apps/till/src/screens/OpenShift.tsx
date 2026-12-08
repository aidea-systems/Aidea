import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { CashEntry } from '@/components/CashEntry'
import { Frame } from '@/components/Frame'
import { Problem } from '@/components/Problem'
import { openShift } from '@/data/api'
import { describeProblem } from '@/data/errors'
import { Button } from '@/design/ui/button'
import type { DeviceRegister, DeviceStaff, DeviceVenue } from '@/state/device'
import { text } from '@/text'

/**
 * Counting the drawer in. Nothing can be sold from a register until someone
 * has said how much cash is in its drawer; that amount is what the count at
 * the end of the shift is compared against.
 */
export function OpenShift({
  venue,
  register,
  staff,
  onOpened,
  onFailure,
  onLogOut,
}: {
  venue: DeviceVenue
  register: DeviceRegister
  staff: DeviceStaff
  onOpened: () => void
  /** Told about every failure, so the caller can react to a log-in that has ended. */
  onFailure: (error: unknown) => void
  onLogOut: () => void
}) {
  const t = text.shift
  const [float, setFloat] = useState(0)
  const open = useMutation({
    mutationFn: () => openShift(venue.id, register.id, float, staff.token),
    onSuccess: onOpened,
    onError: onFailure,
  })

  return (
    <Frame
      title={t.openTitle}
      hint={`${register.name}, ${staff.name}. ${t.openHint}`}
      footer={
        <Button variant="ghost" size="touch" onClick={onLogOut}>
          {text.menu.logOut}
        </Button>
      }
    >
      <CashEntry label={t.float} amount={float} currency={register.currency} onChange={setFloat} disabled={open.isPending} />
      <Problem message={open.isError ? describeProblem(open.error) : null} />
      <Button className="h-14 w-full text-lg" disabled={open.isPending} onClick={() => open.mutate()}>
        {open.isPending ? text.loading : t.open}
      </Button>
    </Frame>
  )
}
