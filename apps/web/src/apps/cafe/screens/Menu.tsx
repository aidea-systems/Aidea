import { useQuery } from '@tanstack/react-query'

import { PageHeader } from '@/design/patterns'
import { listProducts } from '@/data/repositories'
import { CATALOGUE_DAYS, Catalogue, CatalogueKpis, ProductDrawer } from '@/modules/analytics/Catalogue'
import { ImportFreshness, useRecordParam, useUnit } from '@/modules/shared'

/**
 * Menu (spec 8.5, Cafe PRD 9.1): the product catalogue with category and
 * price, and what each product sold. The catalogue itself is shared: a cafe
 * shows it as it is.
 *
 * In the original the catalogue is one of two tabs; the other is the product
 * portfolio, volume against margin. Margins rest on recipes and supplier
 * prices, which this system does not hold yet, so the portfolio is not here
 * and the catalogue stands without a tab strip. Both return with recipes.
 */
export function Menu() {
  const { unitId, unitName, labelOf } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  const products = useQuery({ queryKey: ['unit', unitId, 'products', CATALOGUE_DAYS], queryFn: () => listProducts(unitId, CATALOGUE_DAYS) })

  return (
    <div data-slot="cafe-menu" className="space-y-6">
      <PageHeader title={labelOf('menu', 'Menu')} context={unitName} meta={<ImportFreshness source={products.data?.import} />} />
      <CatalogueKpis products={products} />
      <Catalogue products={products} onOpen={setRecord} selected={recordId} />
      <ProductDrawer products={products} recordId={recordId} onClose={() => setRecord(null)} />
    </div>
  )
}
