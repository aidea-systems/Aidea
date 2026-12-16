import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight } from 'lucide-react'
import { Link } from 'react-router'

import { ADMIN_SCREEN_LABELS, useAccess } from '@/core/access'
import { useOrg } from '@/core/context'
import { EmptyState, ErrorState, PageHeader, type AsyncStatus } from '@/design/patterns'
import { getGroupPerformance } from '@/data/repositories'

import { HeadlineKpis } from '../components/HeadlineKpis'
import { MeasureLegend } from '../components/MeasureLegend'
import { PeopleWithAccess } from '../components/PeopleWithAccess'
import { UnitCards, UnitCardsSkeleton } from '../components/UnitCards'
import { useOpenExceptions } from '@/modules/shared'
import { cardMeasures, measureDefinitions, periodLabel } from '../lib/measures'

/**
 * A company (spec 8.2): its consolidated figures, its business units and the
 * people with access. The route has already checked that the company exists
 * and that the user may open it.
 *
 * Trimmed like Portfolio to what the system records: revenue, and a hotel's
 * occupancy on its card. No targets, contribution, labour or exceptions; a
 * company has no city here.
 */
export function Company({ companyId }: { companyId: string }) {
  const org = useOrg()
  const access = useAccess()
  // Who holds which role is administration: shown to those who may open Users and roles.
  const showPeople = access.canOpenAdmin('users')
  const performance = useQuery({ queryKey: ['group', 'performance'], queryFn: getGroupPerformance })

  const node = org.byId.get(companyId)
  const data = performance.data
  const company = data?.companies.find((entry) => entry.id === companyId)
  const units = (data?.units ?? []).filter((unit) => unit.companyId === companyId && access.canSee('financial', unit.unitId))
  const status: AsyncStatus = performance.isPending ? 'loading' : performance.isError ? 'error' : !company || units.length === 0 ? 'empty' : 'ready'
  const retry = () => void performance.refetch()
  // Read for a user who may open the Exceptions screen: the server gives them to whoever holds exceptions.read.
  const readsExceptions = access.canOpenGroup('exceptions')
  const openExceptions = useOpenExceptions(readsExceptions)
  const companyExceptions = { ...openExceptions, entries: openExceptions.entries.filter((entry) => units.some((unit) => unit.unitId === entry.unitId)) }
  const showsUtilization = units.some((unit) => unit.utilization && access.canSee('operational', unit.unitId))

  const name = node?.name ?? company?.name ?? 'Company'
  const context = ['Company', data ? periodLabel(data.period) : undefined].filter(Boolean).join(' · ')

  return (
    <div data-slot="company" className="space-y-6">
      <PageHeader title={name} context={context} />

      <HeadlineKpis scope={name} performance={data} figures={company} units={units} status={status} onRetry={retry} exceptions={readsExceptions ? companyExceptions : null} />

      <section aria-labelledby="company-units" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <h2 id="company-units" className="text-lg font-semibold text-foreground">
            Business units
          </h2>
          {data && status === 'ready' ? <MeasureLegend measures={cardMeasures(showsUtilization, readsExceptions)} definitions={measureDefinitions(data)} /> : null}
        </div>
        {status === 'loading' ? (
          <UnitCardsSkeleton />
        ) : status === 'error' ? (
          <div className="rounded-lg border border-border bg-surface">
            <ErrorState title="The business units could not be loaded" message="Nothing was lost. Try again." onRetry={retry} />
          </div>
        ) : status === 'empty' || !data ? (
          <div className="rounded-lg border border-border bg-surface">
            <EmptyState title="No business units to show" description="This company has no units your role includes." />
          </div>
        ) : (
          <UnitCards units={units} days={data.period.days} exceptions={readsExceptions ? companyExceptions : null} />
        )}
      </section>

      {showPeople ? (
        <section aria-labelledby="company-people" className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <h2 id="company-people" className="text-lg font-semibold text-foreground">
              People with access
            </h2>
            <Link to="/admin/users" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              {ADMIN_SCREEN_LABELS.users}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          </div>
          <PeopleWithAccess companyId={companyId} />
        </section>
      ) : null}
    </div>
  )
}
