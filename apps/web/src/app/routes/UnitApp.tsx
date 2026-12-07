import { Unplug } from 'lucide-react'
import { useMemo } from 'react'
import { Navigate, useParams, useRoutes } from 'react-router'

import { useAccess } from '@/core/access'
import { isUnitNode, unitDisplayName, useOrg, type OrgNodeView } from '@/core/context'
import { usePacks, type IndustryPack } from '@/core/packs'
import { EmptyState, PageHeader } from '@/design/patterns'
import { moduleRoutes } from '@/modules/routes'

import { NoAccess } from '../pages/NoAccess'
import { NotFound } from '../pages/NotFound'

/**
 * A unit that has nothing to open yet: none of its application's screens has
 * moved into this app, or none of them is switched on for it. The unit exists
 * and can be selected, so it says so instead of looking broken.
 */
function NothingConnected({ unit, pack }: { unit: OrgNodeView; pack: IndustryPack }) {
  const org = useOrg()
  return (
    <div data-slot="nothing-connected" className="space-y-6">
      <PageHeader title={unit.name} context={`${unitDisplayName(org, unit)} · ${pack.label}`} />
      <div className="rounded-lg border border-border bg-surface">
        <EmptyState icon={Unplug} title="Nothing is connected for this venue yet" />
      </div>
    </div>
  )
}

function UnitRoutes({ pack }: { pack: IndustryPack }) {
  // Industry-only screens come from the pack; the shared modules are mounted with the
  // pack's configuration. Both lists hold only the screens that have moved into this app.
  const routes = useMemo(() => [...pack.routes, ...moduleRoutes(pack.modules)], [pack])
  return useRoutes([...routes, { path: '*', element: <NotFound /> }])
}

/**
 * /unit/:unitId/* — opens the unit's industry application. The unit decides the
 * pack; the pack, the unit's modules, the user's role and their permissions
 * decide whether the path may be opened (spec 5.3).
 */
export function UnitApp() {
  const { unitId = '', '*': subpath = '' } = useParams()
  const org = useOrg()
  const packs = usePacks()
  const access = useAccess()

  const unit = org.byId.get(unitId)
  if (!isUnitNode(unit)) return <NotFound />

  const landing = access.unitLanding(unit.id)
  if (!landing) return <NoAccess />

  const pack = packs[unit.industry]

  // The unit may be opened but has no screen to show: its own address says so, any other does not exist.
  if (access.navigation(unit.id).length === 0) {
    return subpath === '' ? <NothingConnected unit={unit} pack={pack} /> : <NotFound />
  }

  const item = access.navItemAt(unit.id, subpath)
  if (!item) return <NotFound />

  if (!access.canOpenUnitPath(unit.id, subpath)) {
    // The unit's own address is how a unit is opened. A role without the home
    // screen (Receptionist, Housekeeper, Host) is taken to where it lands.
    if (subpath === '') return <Navigate to={landing} replace />
    return <NoAccess />
  }

  return <UnitRoutes key={unit.id} pack={pack} />
}
