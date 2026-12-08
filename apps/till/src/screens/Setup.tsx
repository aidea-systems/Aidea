import { useQuery } from '@tanstack/react-query'

import { Frame } from '@/components/Frame'
import { Problem } from '@/components/Problem'
import { listRegisters, listVenuesWithTill } from '@/data/api'
import { describeProblem } from '@/data/errors'
import { EmptyState } from '@/design/patterns/EmptyState'
import { Skeleton } from '@/design/ui/skeleton'
import { Button } from '@/design/ui/button'
import { useDevice } from '@/state/device'
import { text } from '@/text'

const choice = 'h-auto min-h-16 w-full justify-between px-4 py-3 text-left text-lg whitespace-normal'

/**
 * Asked once per tablet: which venue it is in, then which register it stands
 * at. The tablet remembers both.
 */
export function Setup({ onSignOut }: { onSignOut: () => void }) {
  const venue = useDevice((state) => state.venue)
  return venue ? <ChooseRegister onSignOut={onSignOut} /> : <ChooseVenue onSignOut={onSignOut} />
}

function ChooseVenue({ onSignOut }: { onSignOut: () => void }) {
  const t = text.setup
  const chooseVenue = useDevice((state) => state.chooseVenue)
  const venues = useQuery({ queryKey: ['venues'], queryFn: listVenuesWithTill })

  return (
    <Frame
      title={t.venueTitle}
      hint={t.venueHint}
      footer={
        <Button variant="ghost" size="touch" onClick={onSignOut}>
          {t.signOut}
        </Button>
      }
    >
      {venues.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : venues.isError ? (
        <div className="space-y-3">
          <Problem message={describeProblem(venues.error)} />
          <Button variant="outline" size="touch" onClick={() => void venues.refetch()}>
            {text.retry}
          </Button>
        </div>
      ) : venues.data.length === 0 ? (
        <EmptyState size="sm" title={t.noVenues} />
      ) : (
        <ul className="space-y-2">
          {venues.data.map((venue) => (
            <li key={venue.id}>
              <Button variant="outline" className={choice} onClick={() => chooseVenue({ id: venue.id, name: venue.name, industry: venue.industry })}>
                <span className="font-medium">{venue.name}</span>
                {venue.city ? <span className="text-base text-muted-foreground">{venue.city}</span> : null}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  )
}

function ChooseRegister({ onSignOut }: { onSignOut: () => void }) {
  const t = text.setup
  const venue = useDevice((state) => state.venue)
  const chooseRegister = useDevice((state) => state.chooseRegister)
  const forgetPlace = useDevice((state) => state.forgetPlace)
  const registers = useQuery({
    queryKey: ['registers', venue?.id],
    queryFn: () => listRegisters(venue?.id ?? ''),
    enabled: venue !== null,
  })

  return (
    <Frame
      title={t.registerTitle}
      hint={venue ? `${venue.name}. ${t.registerHint}` : t.registerHint}
      footer={
        <>
          <Button variant="ghost" size="touch" onClick={forgetPlace}>
            {t.otherVenue}
          </Button>
          <Button variant="ghost" size="touch" onClick={onSignOut}>
            {t.signOut}
          </Button>
        </>
      }
    >
      {registers.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : registers.isError ? (
        <div className="space-y-3">
          <Problem message={describeProblem(registers.error)} />
          <Button variant="outline" size="touch" onClick={() => void registers.refetch()}>
            {text.retry}
          </Button>
        </div>
      ) : registers.data.length === 0 ? (
        <EmptyState size="sm" title={t.noRegisters} />
      ) : (
        <ul className="space-y-2">
          {registers.data.map((register) => (
            <li key={register.id} className="space-y-1">
              <Button
                variant="outline"
                className={choice}
                disabled={!register.canSell}
                onClick={() =>
                  chooseRegister({
                    id: register.id,
                    name: register.cashRegister.name,
                    code: register.cashRegister.code,
                    premisesCode: register.cashRegister.premisesCode,
                    currency: register.cashRegister.currency,
                  })
                }
              >
                <span className="font-medium">{register.cashRegister.name}</span>
                <span className="text-base text-muted-foreground">
                  {register.canSell ? `${register.cashRegister.premisesCode}/${register.cashRegister.code}` : t.cannotSell}
                </span>
              </Button>
              {register.canSell ? null : <p className="px-1 text-sm text-muted-foreground">{t.cannotSellHint}</p>}
            </li>
          ))}
        </ul>
      )}
    </Frame>
  )
}
