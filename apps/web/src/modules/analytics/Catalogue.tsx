import type { ReactNode } from 'react'

import { formatDate, formatMoney, formatNumber } from '@/core/format'
import { DataTable, KpiCard, RecordDrawer, SummaryFacts, type DataTableColumn, type DataTableFilter } from '@/design/patterns'
import type { ProductListView, ProductView } from '@/data/repositories'

import { countOf, define, loadError, statusOf, useUnit } from '../shared'

export const CATALOGUE_DAYS = 28

/**
 * The catalogue as a Menu screen shows it: what is sold, at what price, and
 * how much of it sold. An application adds what its menu knows on top: the
 * course and the service periods of a dish.
 *
 * In the original this also shows each product's allergens, its recipe, and
 * an estimated cost and margin. None of those is here: this system holds no
 * recipes, supplier prices or allergens yet, and a column that read "none
 * declared" would be a claim about food nobody has made. They return, as
 * built, with what they rest on.
 */
export interface CatalogueConfig {
  /** Accessible name of the table: "Product catalogue". */
  label?: string
  /** What a group of the catalogue is called. A category by default; a section of a menu. */
  group?: { label: string; one: string; many: string }
  /** Extra columns, placed after the group. Keep the table at seven columns or fewer. */
  columns?: DataTableColumn<ProductView>[]
  /** One more filter, after the one on groups. */
  filter?: DataTableFilter<ProductView>
  /** More words to search by. */
  searchText?: (product: ProductView) => string
  /** Extra facts in the drawer of one item. */
  facts?: (product: ProductView) => { label: string; value: ReactNode }[]
}

type ProductsQuery = { data?: ProductListView; isPending: boolean; isError: boolean; refetch: () => unknown }

const CATEGORY = { label: 'Category', one: 'category', many: 'categories' }
const periodOf = (view: ProductListView | undefined) => (view ? `${formatDate(view.period.from)} to ${formatDate(view.period.to)}` : `The last ${CATALOGUE_DAYS} completed days`)
const SALES_NOTE = 'The day that is still trading is left out. A cancelled receipt is taken off on the day it was cancelled.'

/** Two figures about the catalogue: its size, and how much of it did not sell. */
export function CatalogueKpis({ products, config = {} }: { products: ProductsQuery; config?: CatalogueConfig }) {
  const { t } = useUnit()
  const view = products.data
  const rows = view?.products ?? []
  const source = view?.import?.source ?? 'Till'
  const group = config.group ?? CATEGORY
  const items = t('item', { plural: true })
  const groups = new Set(rows.map((product) => product.category)).size
  const unsold = rows.filter((product) => product.qty <= 0)
  const kpi = { status: statusOf(products), empty: { title: `No ${items.toLowerCase()} yet` }, error: loadError('The catalogue', products) }
  const some = view !== undefined && rows.length > 0

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        label={items}
        value={some ? formatNumber(rows.length) : undefined}
        {...kpi}
        definition={define(`${items} on the price list of this ${t('location', { lower: true })}.`, 'The price list', view?.calculatedAt, `Every ${t('item', { lower: true })} that is on sale now.`)}
        footer={some ? <p className="text-sm text-muted-foreground">In {countOf(groups, group.one, group.many)}</p> : undefined}
      />
      <KpiCard
        label={`Not sold in ${CATALOGUE_DAYS} days`}
        value={some ? formatNumber(unsold.length) : undefined}
        {...kpi}
        definition={define(`${items} on the price list with no sales in the last ${CATALOGUE_DAYS} completed days.`, source, view?.calculatedAt, `${periodOf(view)}. ${SALES_NOTE}`)}
      />
    </div>
  )
}

/** The catalogue as a table. A row opens the drawer of its item. */
export function Catalogue({ products, config = {}, onOpen, selected }: { products: ProductsQuery; config?: CatalogueConfig; onOpen: (id: string) => void; selected: string | null }) {
  const { t } = useUnit()
  const view = products.data
  const rows = view?.products ?? []
  const source = view?.import?.source ?? 'Till'
  const group = config.group ?? CATEGORY
  const item = t('item')
  const items = t('item', { plural: true, lower: true })
  const groups = [...new Set(rows.map((product) => product.category))]
  const period = `${periodOf(view)}. ${SALES_NOTE}`

  const columns: DataTableColumn<ProductView>[] = [
    { id: 'product', header: item, sortValue: (product) => product.name, cell: (product) => <span className="font-medium text-foreground">{product.name}</span> },
    { id: 'category', header: group.label, hideOnPhone: true, sortValue: (product) => product.category, cell: (product) => product.category },
    ...(config.columns ?? []),
    {
      id: 'price',
      header: 'Price',
      align: 'right',
      sortValue: (product) => product.price,
      cell: (product) => formatMoney(product.price),
      definition: define('The selling price of one, with tax, as it stands on the price list and at the till.', 'The price list', view?.calculatedAt, 'The price as it is now.'),
    },
    {
      id: 'sold',
      header: `Sold, ${CATALOGUE_DAYS} days`,
      align: 'right',
      sortValue: (product) => product.qty,
      cell: (product) => formatNumber(product.qty),
      definition: define('Units sold in the period, from the receipts of the till.', source, view?.calculatedAt, period),
    },
    {
      id: 'sales',
      header: `Sales, ${CATALOGUE_DAYS} days`,
      align: 'right',
      hideOnPhone: true,
      sortValue: (product) => product.revenue,
      cell: (product) => formatMoney(product.revenue),
      definition: define('What those units brought in, without VAT and consumption tax. It is not the units times the price: the price has tax in it and may have changed in the period.', source, view?.calculatedAt, period),
    },
  ]

  return (
    <DataTable
      label={config.label ?? `${item} catalogue`}
      rows={rows}
      columns={columns}
      getRowId={(product) => product.id}
      searchText={(product) => `${product.name} ${product.category} ${config.searchText?.(product) ?? ''}`}
      searchPlaceholder={`Search ${items}`}
      filters={[
        { id: 'category', label: group.label, options: groups.map((name) => ({ value: name, label: name })), matches: (product, value) => product.category === value },
        ...(config.filter ? [config.filter] : []),
      ]}
      pageSize={12}
      onRowClick={(product) => onOpen(product.id)}
      selectedRowId={selected ?? undefined}
      status={statusOf(products)}
      error={loadError('The catalogue', products)}
      empty={{ title: `No ${items} yet`, description: 'The catalogue appears here once the venue has a price list.' }}
    />
  )
}

/** One item of the catalogue: its price, and what it sold in the period and in the one before. */
export function ProductDrawer({ products, config = {}, recordId, onClose }: { products: ProductsQuery; config?: CatalogueConfig; recordId: string | null; onClose: () => void }) {
  const { t } = useUnit()
  const product = (products.data?.products ?? []).find((entry) => entry.id === recordId)
  const period = periodOf(products.data)
  const item = t('item', { lower: true })
  return (
    <RecordDrawer
      open={recordId !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={product?.name ?? t('item')}
      subtitle={product?.category}
      status={products.isPending ? 'loading' : product ? 'ready' : 'empty'}
      empty={{ title: `This ${item} is not in the catalogue`, description: 'It may have been taken off the price list since the link was made.' }}
      summary={
        product ? (
          <div className="space-y-4">
            <SummaryFacts
              facts={[
                { label: 'Price, with tax', value: formatMoney(product.price) },
                { label: `Sold, ${CATALOGUE_DAYS} days`, value: formatNumber(product.qty) },
                { label: `Sales without tax, ${CATALOGUE_DAYS} days`, value: formatMoney(product.revenue) },
                { label: `Sold, ${CATALOGUE_DAYS} days before`, value: formatNumber(product.previousQty) },
                ...(config.facts?.(product) ?? []),
              ]}
            />
            <p className="text-sm text-muted-foreground">
              {period}. {SALES_NOTE}
            </p>
          </div>
        ) : undefined
      }
    />
  )
}
