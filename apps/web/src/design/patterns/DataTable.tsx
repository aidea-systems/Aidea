import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search, SearchX } from 'lucide-react'
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/design/ui/table'

import { DefinitionPopover, type KpiDefinition } from './DefinitionPopover'
import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, SkeletonRows } from './Skeleton'
import { resolveStatus, type AsyncStateProps } from './state'

export interface DataTableColumn<Row> {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  /** Makes the column sortable. */
  sortValue?: (row: Row) => string | number | Date | null | undefined
  /** For a column that carries a measure: the "i" in its header explains it. */
  definition?: KpiDefinition
  align?: 'left' | 'right'
  /** Hidden below the md breakpoint. The value must still be reachable in the drawer. */
  hideOnPhone?: boolean
  className?: string
}

export interface DataTableFilter<Row> {
  id: string
  label: string
  options: { value: string; label: string }[]
  matches: (row: Row, value: string) => boolean
}

export interface DataTableSort {
  columnId: string
  direction: 'asc' | 'desc'
}

export interface DataTableProps<Row> extends AsyncStateProps {
  /** Accessible name of the table. */
  label: string
  rows: Row[]
  /** At most seven (spec 4.5). More belong in the RecordDrawer. */
  columns: DataTableColumn<Row>[]
  getRowId: (row: Row) => string
  /** Enables the search box. Return the text a row should be found by. */
  searchText?: (row: Row) => string
  searchPlaceholder?: string
  /** At most three visible filters (spec 4.4). */
  filters?: DataTableFilter<Row>[]
  pageSize?: number
  initialSort?: DataTableSort
  /** Row click opens the RecordDrawer. */
  onRowClick?: (row: Row) => void
  selectedRowId?: string
  className?: string
}

const ALL = '__all'
const MAX_COLUMNS = 7
const MAX_FILTERS = 3

function compare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime()
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' })
}

export function DataTable<Row>({
  label,
  rows,
  columns,
  getRowId,
  searchText,
  searchPlaceholder = 'Search',
  filters = [],
  pageSize = 10,
  initialSort,
  onRowClick,
  selectedRowId,
  status,
  empty,
  error,
  className,
}: DataTableProps<Row>) {
  if (import.meta.env.DEV) {
    if (columns.length > MAX_COLUMNS) console.warn(`DataTable "${label}": ${columns.length} columns. The limit is ${MAX_COLUMNS}.`)
    if (filters.length > MAX_FILTERS) console.warn(`DataTable "${label}": ${filters.length} filters. The limit is ${MAX_FILTERS}.`)
  }

  const [query, setQuery] = useState('')
  const [filterValues, setFilterValues] = useState<Record<string, string>>({})
  const [sort, setSort] = useState<DataTableSort | undefined>(initialSort)
  const [page, setPage] = useState(0)

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    let result = rows.filter((row) => {
      if (needle && searchText && !searchText(row).toLowerCase().includes(needle)) return false
      return filters.every((filter) => {
        const value = filterValues[filter.id]
        return !value || value === ALL || filter.matches(row, value)
      })
    })
    const sortColumn = sort ? columns.find((column) => column.id === sort.columnId) : undefined
    if (sort && sortColumn?.sortValue) {
      const read = sortColumn.sortValue
      const factor = sort.direction === 'asc' ? 1 : -1
      result = [...result].sort((a, b) => factor * compare(read(a), read(b)))
    }
    return result
  }, [rows, columns, filters, filterValues, query, searchText, sort])

  const resolved = resolveStatus(status, rows.length === 0)
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const pageRows = visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const filtering = query.trim() !== '' || Object.values(filterValues).some((value) => value && value !== ALL)
  const hasToolbar = Boolean(searchText) || filters.length > 0

  const toggleSort = (columnId: string) => {
    setPage(0)
    setSort((current) => {
      if (current?.columnId !== columnId) return { columnId, direction: 'asc' }
      if (current.direction === 'asc') return { columnId, direction: 'desc' }
      return undefined
    })
  }

  const clearFilters = () => {
    setQuery('')
    setFilterValues({})
    setPage(0)
  }

  const onRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, row: Row) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onRowClick?.(row)
    }
  }

  return (
    <div data-slot="data-table" data-status={resolved} className={cn('rounded-lg border border-border bg-surface', className)}>
      {hasToolbar ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          {searchText ? (
            <div className="relative min-w-40 flex-1 md:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setPage(0)
                }}
                placeholder={searchPlaceholder}
                aria-label={`Search ${label}`}
                disabled={resolved === 'loading' || resolved === 'error'}
                className="pl-8"
              />
            </div>
          ) : null}
          {filters.slice(0, MAX_FILTERS).map((filter) => (
            <Select
              key={filter.id}
              value={filterValues[filter.id] ?? ALL}
              onValueChange={(value) => {
                setFilterValues((current) => ({ ...current, [filter.id]: value }))
                setPage(0)
              }}
              disabled={resolved === 'loading' || resolved === 'error'}
            >
              <SelectTrigger aria-label={filter.label} className="min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{filter.label}: all</SelectItem>
                {filter.options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ))}
        </div>
      ) : null}

      {resolved === 'loading' ? (
        <LoadingRegion label={`Loading ${label}`}>
          <SkeletonRows rows={Math.min(pageSize, 6)} />
        </LoadingRegion>
      ) : resolved === 'error' ? (
        <ErrorState {...error} />
      ) : resolved === 'empty' ? (
        <EmptyState {...empty} />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title="No matching rows"
          description="Try a different search or clear the filters."
          action={
            filtering ? (
              <Button variant="outline" onClick={clearFilters}>
                Clear search and filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <Table aria-label={label}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {columns.map((column) => {
                  const sorted = sort?.columnId === column.id ? sort.direction : undefined
                  const SortIcon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown
                  return (
                    <TableHead
                      key={column.id}
                      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                      className={cn(
                        'px-3 text-sm text-muted-foreground',
                        column.align === 'right' && 'text-right',
                        column.hideOnPhone && 'max-md:hidden',
                        column.className,
                      )}
                    >
                      <span className={cn('inline-flex items-center gap-0.5', column.align === 'right' && 'flex-row-reverse')}>
                        {column.sortValue ? (
                          <button
                            type="button"
                            onClick={() => toggleSort(column.id)}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-sm font-medium hover:text-foreground',
                              sorted && 'text-foreground',
                              column.align === 'right' && 'flex-row-reverse',
                            )}
                          >
                            {column.header}
                            <SortIcon className={cn('size-3.5', !sorted && 'opacity-60')} aria-hidden />
                          </button>
                        ) : (
                          column.header
                        )}
                        {column.definition ? (
                          <DefinitionPopover label={column.header} definition={column.definition} align={column.align === 'right' ? 'end' : 'start'} />
                        ) : null}
                      </span>
                    </TableHead>
                  )
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map((row) => {
                const id = getRowId(row)
                return (
                  <TableRow
                    key={id}
                    data-state={selectedRowId === id ? 'selected' : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={onRowClick ? (event) => onRowKeyDown(event, row) : undefined}
                    className={cn(
                      'h-10 data-[state=selected]:bg-primary-soft',
                      onRowClick && 'cursor-pointer focus-visible:outline-offset-[-2px]',
                    )}
                  >
                    {columns.map((column) => (
                      <TableCell
                        key={column.id}
                        className={cn(
                          'px-3 py-1.5 text-base',
                          column.align === 'right' && 'text-right',
                          column.hideOnPhone && 'max-md:hidden',
                          column.className,
                        )}
                      >
                        {column.cell(row)}
                      </TableCell>
                    ))}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between gap-3 border-t border-border px-3 py-2">
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {currentPage * pageSize + 1}–{Math.min((currentPage + 1) * pageSize, visible.length)} of {visible.length}
            </p>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Previous page"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Next page"
                disabled={currentPage >= pageCount - 1}
                onClick={() => setPage(currentPage + 1)}
              >
                <ChevronRight aria-hidden />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
