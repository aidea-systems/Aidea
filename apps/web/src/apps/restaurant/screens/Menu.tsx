import { useQuery } from '@tanstack/react-query'

import { PageHeader } from '@/design/patterns'
import { listProducts } from '@/data/repositories'
import { CATALOGUE_DAYS, Catalogue, CatalogueKpis, ProductDrawer, type CatalogueConfig } from '@/modules/analytics/Catalogue'
import { ImportFreshness, useRecordParam, useUnit } from '@/modules/shared'

/**
 * Menu (spec 8.6, Restaurant PRD 11): the dishes with the section they are
 * in, and what each sold. The catalogue is the shared one, with what a menu
 * adds.
 *
 * In the original a dish also has a course and the service periods it is
 * served at, the menu has a Structure tab of sections and courses, and a tab
 * of menu engineering, volume against contribution. Nothing records courses,
 * service periods of a dish, recipes or costs here, so the dishes stand
 * without a tab strip, as on the cafe's Menu. They return with those.
 */
export function Menu() {
  const { unitId, unitName, labelOf } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  const products = useQuery({ queryKey: ['unit', unitId, 'products', CATALOGUE_DAYS], queryFn: () => listProducts(unitId, CATALOGUE_DAYS) })

  const config: CatalogueConfig = {
    label: 'Dishes of the menu',
    group: { label: 'Section', one: 'section', many: 'sections' },
  }

  return (
    <div data-slot="restaurant-menu" className="space-y-6">
      <PageHeader title={labelOf('menu', 'Menu')} context={unitName} meta={<ImportFreshness source={products.data?.import} />} />
      <CatalogueKpis products={products} config={config} />
      <Catalogue products={products} config={config} onOpen={setRecord} selected={recordId} />
      <ProductDrawer products={products} config={config} recordId={recordId} onClose={() => setRecord(null)} />
    </div>
  )
}
