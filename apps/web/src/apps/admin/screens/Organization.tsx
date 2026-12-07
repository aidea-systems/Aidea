import { useQuery } from '@tanstack/react-query'
import { Building2, ChevronRight, Network } from 'lucide-react'
import { useState } from 'react'

import { ADMIN_SCREEN_LABELS, useAccess } from '@/core/access'
import { CONTEXT_ICONS } from '@/core/context'
import { industryName, usePacks } from '@/core/packs'
import { EmptyState, ErrorState, LoadingRegion, PageHeader, RecordDrawer, SkeletonRows, StatusChip, SummaryFacts } from '@/design/patterns'
import { describeFailure, getOrganizationDetail, type OrgUnitDetailView } from '@/data/repositories'

const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`

/** 7 becomes "07:00", 22.5 "22:30", 29 "05:00" (hours are counted from midnight of the business date). */
const clock = (hours: number) => {
  const whole = Math.floor(hours)
  return `${String(whole % 24).padStart(2, '0')}:${String(Math.round((hours - whole) * 60)).padStart(2, '0')}`
}

const businessDayText = ({ startHour, endHour }: OrgUnitDetailView['businessDay']) =>
  startHour === 0 && endHour === 24
    ? 'Calendar day: midnight to midnight'
    : endHour <= startHour
      ? `${clock(startHour)} to ${clock(endHour)} the next day`
      : `${clock(startHour)} to ${clock(endHour)}`

const tradingText = (opens: number, closes: number) =>
  opens === 0 && closes === 24 ? 'Open around the clock' : `${clock(opens)} to ${clock(closes)}${closes > 24 ? ' the next day' : ''}`

const BRANCH = 'ml-4 space-y-1 border-l border-border pl-3'

/**
 * Organization (spec 8.8): the tree of group, companies, units, outlets and
 * departments. A unit opens its detail: industry, address, business-day setting.
 * Read-only. What the server does not hold yet (a company's city, trading
 * hours, departments, the size of a unit) is left out, not invented.
 */
export function Organization() {
  const packs = usePacks()
  const access = useAccess()
  const query = useQuery({ queryKey: ['organization', 'detail'], queryFn: getOrganizationDetail })
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const data = query.data
  const units = data?.units ?? []
  const selected = units.find((unit) => unit.id === selectedId)
  const nameOf = (id: string | undefined) => (id ? (units.find((unit) => unit.id === id)?.name ?? data?.companies.find((company) => company.id === id)?.name) : undefined)

  const unitNode = (unit: OrgUnitDetailView) => {
    const pack = packs[unit.industry]
    const Icon = CONTEXT_ICONS[pack.accent]
    const outlets = units.filter((entry) => entry.parentUnitId === unit.id)
    return (
      <li key={unit.id} data-unit={unit.id}>
        <button
          type="button"
          onClick={() => setSelectedId(unit.id)}
          aria-label={`${unit.name}, ${industryName(pack)}${unit.kind === 'outlet' ? ' outlet' : ''}. Open details`}
          className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-surface-muted max-md:min-h-11"
        >
          <span data-accent={pack.accent} className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Icon className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-medium text-foreground">{unit.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {industryName(pack)}
              {unit.kind === 'outlet' ? ' outlet' : ''}
              {unit.city ? ` · ${unit.city}` : ''}
            </span>
          </span>
          <span className="shrink-0 text-sm text-muted-foreground max-md:hidden">{unit.facts[0]}</span>
          <span className="w-20 shrink-0 text-right text-sm text-muted-foreground max-sm:hidden">{people(unit.employees)}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
        {/* Nothing below a unit that has neither outlets nor departments: an empty branch would draw a stray line. */}
        {outlets.length > 0 || unit.departments.length > 0 ? (
          <ul className={BRANCH}>
            {outlets.map(unitNode)}
            {unit.departments.length > 0 ? (
              <li>
                <ul aria-label={`Departments of ${unit.name}`} className="flex flex-wrap gap-1.5 px-2 py-1">
                  {unit.departments.map((department) => (
                    <li key={department.name} className="inline-flex h-6 items-center gap-1.5 rounded-md bg-surface-muted px-2 text-xs text-foreground">
                      {department.name}
                      <span className="text-muted-foreground">{department.employees}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ) : null}
          </ul>
        ) : null}
      </li>
    )
  }

  return (
    <div data-slot="organization" className="space-y-6">
      <PageHeader
        title={ADMIN_SCREEN_LABELS.organization}
        context={data ? `${data.group.name} · ${data.companies.length} companies, ${units.length} business units and outlets` : 'Administration'}
      />

      <div className="rounded-lg border border-border bg-surface">
        {query.isPending ? (
          <LoadingRegion label="Loading the organization">
            <SkeletonRows rows={8} />
          </LoadingRegion>
        ) : query.isError ? (
          <ErrorState title="The organization could not be loaded" message={describeFailure(query.error)} onRetry={() => void query.refetch()} />
        ) : !data || data.companies.length === 0 ? (
          <EmptyState icon={Network} title="No companies yet" description="Companies and their business units appear here once they are set up." />
        ) : (
          <ul aria-label="Organization tree" className="space-y-1 p-3">
            <li>
              <div className="flex items-center gap-3 px-2 py-1.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                  <Building2 className="size-4" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-base font-semibold text-foreground">{data.group.name}</span>
                  <span className="block text-xs text-muted-foreground">Group</span>
                </span>
              </div>
              <ul className={BRANCH}>
                {data.companies.map((company) => (
                  <li key={company.id} data-company={company.id}>
                    <div className="flex items-center gap-3 px-2 py-1.5">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-muted text-muted-foreground">
                        <Building2 className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-base font-medium text-foreground">{company.name}</span>
                        <span className="block text-xs text-muted-foreground">Company{company.city ? ` · ${company.city}` : ''}</span>
                      </span>
                    </div>
                    <ul className={BRANCH}>{units.filter((unit) => unit.companyId === company.id && !unit.parentUnitId).map(unitNode)}</ul>
                  </li>
                ))}
              </ul>
            </li>
          </ul>
        )}
      </div>

      <RecordDrawer
        open={selected !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null)
        }}
        title={selected?.name ?? ''}
        subtitle={selected ? `${packs[selected.industry].label} · ${nameOf(selected.companyId) ?? ''}` : undefined}
        chip={selected ? <StatusChip label={selected.kind === 'outlet' ? 'Outlet' : 'Business unit'} /> : undefined}
        fullPageHref={selected ? (access.unitLanding(selected.id) ?? undefined) : undefined}
        summary={
          selected ? (
            <div className="space-y-3">
              <SummaryFacts
                facts={[
                  { label: 'Industry', value: industryName(packs[selected.industry]) },
                  { label: selected.kind === 'outlet' ? 'Part of' : 'Company', value: nameOf(selected.parentUnitId ?? selected.companyId) ?? '' },
                  ...(selected.opens !== undefined && selected.closes !== undefined
                    ? [{ label: 'Trading hours', value: tradingText(selected.opens, selected.closes) }]
                    : []),
                  { label: 'Employees', value: people(selected.employees) },
                ]}
              />
              <dl className="space-y-3">
                {selected.address ? (
                  <div>
                    <dt className="text-xs text-muted-foreground">Address</dt>
                    <dd className="text-base text-foreground">{selected.address}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-xs text-muted-foreground">Business day</dt>
                  <dd className="text-base text-foreground">{businessDayText(selected.businessDay)}</dd>
                  <dd className="text-sm text-muted-foreground">Reports group sales by business day, not by calendar day.</dd>
                </div>
                {selected.facts.length > 0 ? (
                  <div>
                    <dt className="text-xs text-muted-foreground">Size</dt>
                    <dd className="text-base text-foreground">{selected.facts.join(' · ')}</dd>
                  </div>
                ) : null}
              </dl>
            </div>
          ) : undefined
        }
        tabs={
          selected
            ? [
                {
                  id: 'departments',
                  label: 'Departments',
                  content:
                    selected.departments.length === 0 ? (
                      <EmptyState size="sm" title="No departments" description="This unit has no departments set up." />
                    ) : (
                      <ul className="divide-y divide-border">
                        {selected.departments.map((department) => (
                          <li key={department.name} className="flex items-center justify-between gap-3 py-2 text-base">
                            <span className="text-foreground">{department.name}</span>
                            <span className="text-sm text-muted-foreground">{people(department.employees)}</span>
                          </li>
                        ))}
                      </ul>
                    ),
                },
              ]
            : []
        }
      />
    </div>
  )
}
