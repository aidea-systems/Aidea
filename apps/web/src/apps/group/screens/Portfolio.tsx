import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router'

import { GROUP_SCREEN_LABELS, useAccess } from '@/core/access'
import { useOrg } from '@/core/context'
import { EmptyState, ErrorState, PageHeader, type AsyncStatus } from '@/design/patterns'
import { getGroupPerformance } from '@/data/repositories'

import { HeadlineKpis } from '../components/HeadlineKpis'
import { MeasureLegend } from '../components/MeasureLegend'
import { UnitCards, UnitCardsSkeleton } from '../components/UnitCards'
import { useOpenExceptions } from '@/modules/shared'
import { cardMeasures, measureDefinitions, money, periodLabel } from '../lib/measures'

/**
 * Portfolio (spec 8.2): the headline figures for the group, then one card per
 * business unit, grouped by company.
 *
 * It shows revenue, which is what this system records for every venue today:
 * each receipt of a venue's till is in the ledger; and a hotel's occupancy.
 * The original also shows targets, an estimated contribution, labour cost,
 * guest ratings and open exceptions. Those are not here until something
 * records them; see ../lib/measures. A company's name opens its page.
 */
export function Portfolio() {
  const org = useOrg()
  const access = useAccess()
  const performance = useQuery({ queryKey: ['group', 'performance'], queryFn: getGroupPerformance })

  const data = performance.data
  const units = (data?.units ?? []).filter((unit) => access.canSee('financial', unit.unitId))
  const status: AsyncStatus = performance.isPending ? 'loading' : performance.isError ? 'error' : units.length === 0 ? 'empty' : 'ready'
  const retry = () => void performance.refetch()
  // Read for a user who may open the Exceptions screen: the server gives them to whoever holds exceptions.read.
  const readsExceptions = access.canOpenGroup('exceptions')
  const openExceptions = useOpenExceptions(readsExceptions)
  const showsUtilization = units.some((unit) => unit.utilization && access.canSee('operational', unit.unitId))
  const companies = (data?.companies ?? [])
    .map((company) => ({ ...company, units: units.filter((unit) => unit.companyId === company.id) }))
    .filter((company) => company.units.length > 0)

  return (
    <div data-slot="portfolio" className="space-y-6">
      <PageHeader title={GROUP_SCREEN_LABELS.portfolio} context={data ? `${org.root.name} · ${periodLabel(data.period)}` : org.root.name} />

      <HeadlineKpis scope="the group" performance={data} figures={data?.group} units={units} status={status} onRetry={retry} exceptions={readsExceptions ? openExceptions : null} />

      <section aria-labelledby="portfolio-units" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <h2 id="portfolio-units" className="text-lg font-semibold text-foreground">
            Business units
          </h2>
          {data && status === 'ready' ? <MeasureLegend measures={cardMeasures(showsUtilization, readsExceptions)} definitions={measureDefinitions(data)} /> : null}
        </div>

        {status === 'loading' ? (
          <UnitCardsSkeleton count={6} />
        ) : status === 'error' ? (
          <div className="rounded-lg border border-border bg-surface">
            <ErrorState title="The business units could not be loaded" message="Nothing was lost. Try again." onRetry={retry} />
          </div>
        ) : status === 'empty' || !data ? (
          <div className="rounded-lg border border-border bg-surface">
            <EmptyState title="No business units to show" description="Units appear here once your role includes their figures." />
          </div>
        ) : (
          companies.map((company) => (
            <section key={company.id} aria-label={company.name} data-company={company.id} className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="text-base font-semibold text-foreground">
                  {access.canOpenGroup('company', company.id) ? (
                    <Link to={`/group/companies/${company.id}`} className="inline-flex items-center gap-1 hover:underline">
                      {company.name}
                      <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                    </Link>
                  ) : (
                    company.name
                  )}
                </h3>
                <p className="text-sm text-muted-foreground">{money(company.current.revenue)}</p>
              </div>
              <UnitCards units={company.units} days={data.period.days} headingLevel={4} exceptions={readsExceptions ? openExceptions : null} />
            </section>
          ))
        )}
      </section>
    </div>
  )
}
