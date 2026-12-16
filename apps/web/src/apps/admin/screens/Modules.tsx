import { ArrowUpRight, Blocks } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { ADMIN_SCREEN_LABELS, useAccess } from '@/core/access'
import { isUnitNode, unitDisplayName, useOrg } from '@/core/context'
import { modulesOfPack, moduleState, PLANNED_MODULES, useEntitlementsQuery, useSetModuleEnabled, type ModuleState } from '@/core/entitlements'
import { INDUSTRY_IDS, industryName, NAV_GROUPS, usePacks, type IndustryId } from '@/core/packs'
import { describeFailure, isAlwaysOn } from '@/data/repositories'
import { EmptyState, ErrorState, LoadingRegion, PageHeader, SkeletonRows, StatusChip, type Tone } from '@/design/patterns'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { Switch } from '@/design/ui/switch'

const STATE: Record<ModuleState, { label: string; tone: Tone }> = {
  enabled: { label: 'Enabled', tone: 'good' },
  available: { label: 'Available', tone: 'neutral' },
  planned: { label: 'Planned', tone: 'accent' },
}

/**
 * Modules (spec 8.8): per unit, every module of its application as Enabled or
 * Available, and what is not built yet as Planned: a module of the application
 * that the server has no switch for, and the capabilities of the four PRDs
 * that have no screens. Switching a module changes that unit's navigation at once.
 */
export function Modules() {
  const org = useOrg()
  const packs = usePacks()
  const access = useAccess()
  const entitlements = useEntitlementsQuery()
  const setEnabled = useSetModuleEnabled()
  const [params, setParams] = useSearchParams()

  const units = org.nodes.filter(isUnitNode)
  // The unit is kept in the address, so a reload or a shared link opens the same one.
  const unit = units.find((node) => node.id === params.get('unit')) ?? units[0]
  const pack = unit ? packs[unit.industry] : undefined
  const disabled = entitlements.data ?? {}
  const modules = pack ? modulesOfPack(pack) : []
  const stateOf = (module: string): ModuleState => (unit ? moduleState(disabled, unit.id, module, unit.industry) : 'planned')
  const countOf = (state: ModuleState) => modules.filter((entry) => stateOf(entry.module) === state).length
  const enabledCount = countOf('enabled')
  const availableCount = countOf('available')
  const plannedCount = PLANNED_MODULES.length + countOf('planned')
  const navigation = unit ? access.navigation(unit.id) : []
  const unitHref = unit ? access.unitLanding(unit.id) : null

  // What applies to this unit's application comes first.
  const applies = (industries: readonly IndustryId[]) => pack !== undefined && industries.includes(pack.id)
  const planned = [...PLANNED_MODULES].sort((a, b) => Number(applies(b.industries)) - Number(applies(a.industries)))
  const applicationsOf = (industries: readonly IndustryId[]) =>
    industries.length === INDUSTRY_IDS.length ? 'All four applications' : industries.map((industry) => industryName(packs[industry])).join(', ')

  const toggle = (module: string, label: string, enabled: boolean) => {
    if (!unit) return
    setEnabled.mutate(
      { unitId: unit.id, module, enabled, industry: unit.industry },
      {
        onSuccess: () => toast.success(`${label} switched ${enabled ? 'on' : 'off'} for ${unit.name}`),
        onError: () => toast.error(`${label} could not be switched. Nothing was changed.`),
      },
    )
  }

  return (
    <div data-slot="modules" className="space-y-6">
      <PageHeader
        title={ADMIN_SCREEN_LABELS.modules}
        context={unit && pack ? `${unitDisplayName(org, unit)} · ${pack.label}` : `${org.root.name} · Administration`}
        meta={
          unit && entitlements.isSuccess ? (
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusChip label={`${enabledCount} enabled`} tone="good" />
              {availableCount > 0 ? <StatusChip label={`${availableCount} available`} /> : null}
              <StatusChip label={`${plannedCount} planned`} tone="accent" />
            </span>
          ) : undefined
        }
      />

      {units.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface">
          <EmptyState icon={Blocks} title="No business units yet" description="Modules are switched on per unit. Units appear here once they are set up." />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Select value={unit?.id} onValueChange={(value) => setParams({ unit: value }, { replace: true })}>
              <SelectTrigger aria-label="Business unit" className="min-w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {units.map((node) => (
                  <SelectItem key={node.id} value={node.id}>
                    {unitDisplayName(org, node)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">Modules are switched on and off for one unit at a time.</p>
          </div>

          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <section aria-labelledby="modules-list" className="rounded-lg border border-border bg-surface">
              <h2 id="modules-list" className="border-b border-border px-4 py-3 text-base font-semibold text-foreground">
                Modules of {pack?.label}
              </h2>
              {entitlements.isPending ? (
                <LoadingRegion label="Loading modules">
                  <SkeletonRows rows={8} />
                </LoadingRegion>
              ) : entitlements.isError ? (
                <ErrorState title="The modules could not be loaded" message={describeFailure(entitlements.error)} onRetry={() => void entitlements.refetch()} />
              ) : modules.length === 0 ? (
                <EmptyState icon={Blocks} title="This application has no modules" description="Modules appear here once the application offers them." />
              ) : (
                NAV_GROUPS.map((group) => {
                  const entries = modules.filter((entry) => entry.groupId === group.id)
                  if (entries.length === 0) return null
                  return (
                    <div key={group.id} role="group" aria-label={group.label} className="border-b border-border last:border-b-0">
                      <h3 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{group.label}</h3>
                      <ul>
                        {entries.map((entry) => {
                          const state = stateOf(entry.module)
                          const busy = setEnabled.isPending && setEnabled.variables?.module === entry.module
                          return (
                            <li key={entry.module} data-module={entry.module} data-state={state} className="flex items-center gap-3 px-4 py-2">
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-base font-medium text-foreground">{entry.label}</p>
                                <p className="truncate text-sm text-muted-foreground">Navigation: {entry.items.map((item) => item.label).join(', ')}</p>
                              </div>
                              <StatusChip label={STATE[state].label} tone={STATE[state].tone} />
                              <Switch
                                checked={state === 'enabled'}
                                disabled={busy || state === 'planned' || isAlwaysOn(entry.module)}
                                aria-label={`${entry.label} for ${unit?.name ?? 'this unit'}`}
                                onCheckedChange={(checked) => toggle(entry.module, entry.label, checked)}
                              />
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )
                })
              )}
            </section>

            <section aria-labelledby="modules-navigation" data-slot="navigation-preview" className="rounded-lg border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 id="modules-navigation" className="text-base font-semibold text-foreground">
                  Navigation of {unit?.name}
                </h2>
                <p className="text-sm text-muted-foreground">What people at this unit find in the sidebar, before their role narrows it.</p>
              </div>
              {entitlements.isPending ? (
                <LoadingRegion label="Loading navigation">
                  <SkeletonRows rows={6} />
                </LoadingRegion>
              ) : (
                <div className="space-y-3 p-4">
                  {navigation.map((group) => (
                    <div key={group.id}>
                      <p className="pb-1 text-xs font-medium text-muted-foreground">{group.label}</p>
                      <ul className="space-y-0.5">
                        {group.items.map((item) => (
                          <li key={item.id} className="flex items-center gap-2 text-sm text-foreground">
                            <item.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            {item.label}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  {unitHref ? (
                    <Link to={unitHref} className="inline-flex items-center gap-1 pt-1 text-sm font-medium text-primary hover:underline">
                      Open {unit?.name}
                      <ArrowUpRight className="size-3.5" aria-hidden />
                    </Link>
                  ) : null}
                </div>
              )}
            </section>
          </div>

          <section aria-labelledby="modules-planned" data-slot="planned-modules" className="rounded-lg border border-border bg-surface">
            <div className="border-b border-border px-4 py-3">
              <h2 id="modules-planned" className="text-base font-semibold text-foreground">
                Planned modules
              </h2>
              <p className="text-sm text-muted-foreground">Described in the product requirements, with no screens yet. They cannot be switched on yet.</p>
            </div>
            <ul className="divide-y divide-border">
              {planned.map((entry) => (
                <li key={entry.id} data-module={entry.id} data-state="planned" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="text-base font-medium text-foreground">{entry.label}</p>
                    <p className="text-sm text-muted-foreground">{entry.description}</p>
                  </div>
                  <p className="text-sm text-muted-foreground">{applicationsOf(entry.industries)}</p>
                  <StatusChip label={STATE.planned.label} tone={STATE.planned.tone} />
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  )
}
