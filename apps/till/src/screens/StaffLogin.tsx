import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { Frame } from '@/components/Frame'
import { Keypad } from '@/components/Keypad'
import { Problem } from '@/components/Problem'
import { listStaff, startStaffSession } from '@/data/api'
import { describePinProblem, describeProblem } from '@/data/errors'
import type { StaffMember } from '@/data/types'
import { EmptyState } from '@/design/patterns/EmptyState'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { formatTime } from '@/domain/time'
import { useDevice } from '@/state/device'
import { text } from '@/text'

const PIN_MIN = 4
const PIN_MAX = 8

/**
 * Who is at the till: a name from the venue's staff, then that person's PIN.
 * The PIN lives in this component while it is typed, goes to the server once,
 * and is dropped whatever the answer. It is never stored.
 */
export function StaffLogin() {
  const t = text.staffLogin
  const venue = useDevice((state) => state.venue)
  const forgetPlace = useDevice((state) => state.forgetPlace)
  const [person, setPerson] = useState<StaffMember | null>(null)
  const staff = useQuery({ queryKey: ['staff', venue?.id], queryFn: () => listStaff(venue?.id ?? ''), enabled: venue !== null })

  if (person) return <EnterPin person={person} onBack={() => setPerson(null)} />

  return (
    <Frame
      wide
      title={t.title}
      hint={venue ? `${venue.name}. ${t.hint}` : t.hint}
      footer={
        <Button variant="ghost" size="touch" onClick={forgetPlace}>
          {t.changeRegister}
        </Button>
      }
    >
      {staff.isPending ? (
        <Skeleton className="h-20 w-full" />
      ) : staff.isError ? (
        <div className="space-y-3">
          <Problem message={describeProblem(staff.error)} />
          <Button variant="outline" size="touch" onClick={() => void staff.refetch()}>
            {text.retry}
          </Button>
        </div>
      ) : staff.data.length === 0 ? (
        <EmptyState size="sm" title={t.noStaff} />
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {staff.data.map((member) => (
            <li key={member.id}>
              <Button variant="outline" className="h-20 w-full text-xl whitespace-normal" onClick={() => setPerson(member)}>
                {member.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  )
}

function EnterPin({ person, onBack }: { person: StaffMember; onBack: () => void }) {
  const t = text.staffLogin
  const venue = useDevice((state) => state.venue)
  const logIn = useDevice((state) => state.logIn)
  const [pin, setPin] = useState('')

  const login = useMutation({
    mutationFn: (typed: string) => startStaffSession(venue?.id ?? '', person.id, typed),
    onSuccess: (started) => logIn({ staffMemberId: started.staffMember.id, name: started.staffMember.name, token: started.token }),
    // Right or wrong, the PIN that was typed is not kept.
    onSettled: () => setPin(''),
  })

  return (
    <Frame
      title={t.pinFor(person.name)}
      hint={t.pinHint}
      footer={
        <Button variant="ghost" size="touch" onClick={onBack}>
          {text.back}
        </Button>
      }
    >
      <div className="flex h-14 items-center justify-center gap-3 rounded-lg border border-border-strong bg-background" aria-label={`${pin.length} digits entered`} data-slot="pin">
        {pin.length === 0 ? (
          <span className="text-muted-foreground">····</span>
        ) : (
          Array.from({ length: pin.length }, (_, index) => <span key={index} className="size-3.5 rounded-full bg-foreground" />)
        )}
      </div>
      <Problem message={login.isError ? describePinProblem(login.error, formatTime) : null} />
      <Keypad
        disabled={login.isPending}
        onDigit={(digit) => {
          login.reset()
          setPin((current) => (current.length < PIN_MAX ? `${current}${digit}` : current))
        }}
        onBackspace={() => setPin((current) => current.slice(0, -1))}
      />
      <Button className="h-14 w-full text-lg" disabled={pin.length < PIN_MIN || login.isPending} onClick={() => login.mutate(pin)}>
        {login.isPending ? text.loading : t.submit}
      </Button>
    </Frame>
  )
}
