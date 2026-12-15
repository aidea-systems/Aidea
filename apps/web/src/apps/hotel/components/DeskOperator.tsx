import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { getMyStaffMember, listDeskStaff, logInAtDesk, logInAtDeskAsMe, logOutOfDesk, useDeskOperator } from '@/data/repositories'
import { Field, SelectField, useUnit } from '@/modules/shared'

/**
 * Who is at the desk: the name-and-PIN step that taking a payment and
 * cancelling an invoice share. Not in the original, where a payment is a
 * plain entry: here both make a receipt of the till, and a receipt carries the
 * name and OIB of the person who issues it (ADR 0025).
 *
 * The desk remembers who logged in until the page is reloaded or they step
 * away ("Someone else"). The PIN lives in this form only until it is sent,
 * once, and is kept nowhere.
 *
 * A signed-in user linked to a staff member is offered as themselves, with
 * no PIN (ADR 0026, decision 15); "Someone else" asks for a name and PIN as
 * before. Not in the original either.
 *
 * `ensure` is called first by the action that needs someone at the desk: it
 * logs the chosen person in when nobody is. `clearPin` after a failure, so a
 * wrong PIN is typed again and not sent again.
 */
export function useDeskLogIn({ verb, busy }: { verb: string; busy: boolean }): { ready: boolean; ensure: () => Promise<void>; clearPin: () => void; fields: ReactNode } {
  const { unitId } = useUnit()
  const operator = useDeskOperator(unitId)
  const [staffMemberId, setStaffMemberId] = useState('')
  const [pin, setPin] = useState('')
  const [someoneElse, setSomeoneElse] = useState(false)
  // Read when the form opens and never from memory: who works here, and whom the sign-in is linked to, can change.
  const me = useQuery({ queryKey: ['unit', unitId, 'desk-me'], queryFn: getMyStaffMember, gcTime: 0 })
  const staff = useQuery({ queryKey: ['unit', unitId, 'desk-staff'], queryFn: () => listDeskStaff(unitId), enabled: operator === null, gcTime: 0 })
  const myself = someoneElse ? null : (me.data ?? null)

  const named = (name: string, action: ReactNode) => (
    <p className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm text-foreground">
      <span>
        {`${verb} by `}
        <span className="font-medium">{name}</span>
      </span>
      {action}
    </p>
  )
  const someoneElseButton = (onClick: () => void) => (
    <Button variant="link" size="sm" onClick={onClick} disabled={busy} className="h-auto p-0">
      Someone else
    </Button>
  )

  const fields = operator ? (
    named(
      operator.staffMemberId === me.data?.staffMemberId ? `${operator.name} (you)` : operator.name,
      someoneElseButton(() => {
        logOutOfDesk(unitId)
        setSomeoneElse(true)
      }),
    )
  ) : myself ? (
    named(
      `${myself.name} (you)`,
      someoneElseButton(() => setSomeoneElse(true)),
    )
  ) : (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField
        label={`${verb} by`}
        value={staffMemberId}
        onChange={setStaffMemberId}
        options={(staff.data ?? []).map((member) => ({ value: member.staffMemberId, label: member.name }))}
        placeholder={staff.isLoading ? 'Loading' : 'Choose your name'}
      />
      <Field label="PIN">
        {(control) => (
          <Input {...control} type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))} className="max-md:h-11" />
        )}
      </Field>
      <p className="text-sm text-muted-foreground sm:col-span-2">The receipt carries the name and OIB of whoever does this. The PIN is the one you use at a till.</p>
      {staff.isSuccess && staff.data.length === 0 ? (
        <p role="alert" className="text-sm text-bad sm:col-span-2">
          Nobody is listed as working at this property. Staff are added in the organization's settings.
        </p>
      ) : null}
      {me.data && someoneElse ? (
        <Button variant="link" size="sm" onClick={() => setSomeoneElse(false)} disabled={busy} className="h-auto justify-self-start p-0 sm:col-span-2">
          {`It is me, ${me.data.name}`}
        </Button>
      ) : null}
    </div>
  )

  return {
    ready: operator !== null || myself !== null || (staffMemberId !== '' && /^\d{4,8}$/.test(pin)),
    ensure: async () => {
      if (operator !== null) return
      if (myself !== null) {
        try {
          await logInAtDeskAsMe(unitId)
        } catch (error) {
          // Refused as themselves: the name and PIN are asked for, and the sentence says why.
          setSomeoneElse(true)
          throw error
        }
        return
      }
      await logInAtDesk(unitId, staffMemberId, pin)
      setPin('')
    },
    clearPin: () => setPin(''),
    fields,
  }
}
