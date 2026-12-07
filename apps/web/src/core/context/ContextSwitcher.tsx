import { Check, ChevronsUpDown } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { useAccess } from '@/core/access/useAccess'
import { industryName, usePacks } from '@/core/packs'
import { cn } from '@/design/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/design/ui/popover'

import { useCurrentContext } from './current'
import { CONTEXT_ICONS } from './icons'
import { useOrg } from './OrgProvider'
import { isUnitNode, type OrgNodeView } from './organization'

const INDENT = { group: 'pl-2', company: 'pl-5', unit: 'pl-8', outlet: 'pl-12' } as const

/**
 * Tree popover: group, company, business unit, outlets (spec 5.1). It lists
 * only what the persona may open. A parent they may not open stays as a plain
 * label so the structure remains readable.
 */
export function ContextSwitcher() {
  const org = useOrg()
  const packs = usePacks()
  const access = useAccess()
  const current = useCurrentContext()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)

  const hrefOf = (node: OrgNodeView): string | null => {
    if (node.kind === 'group') return access.canOpenGroup('portfolio') ? '/group' : null
    if (node.kind === 'company') return access.canOpenGroup('company', node.id) ? `/group/companies/${node.id}` : null
    return access.unitLanding(node.id)
  }

  const hrefs = new Map(org.nodes.map((node) => [node.id, hrefOf(node)]))
  const hasOpenableDescendant = (node: OrgNodeView): boolean =>
    (org.childrenOf.get(node.id) ?? []).some((child) => hrefs.get(child.id) !== null || hasOpenableDescendant(child))
  const rows = org.nodes.filter((node) => hrefs.get(node.id) !== null || hasOpenableDescendant(node))

  const CurrentIcon = CONTEXT_ICONS[current.accent]
  const currentId = current.kind === 'admin' ? null : current.node.id

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="context-switcher"
          aria-label={`Context: ${current.node.name}. Change context`}
          className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border bg-surface py-1 pr-2 pl-1 text-left hover:bg-surface-muted max-md:h-11 max-sm:gap-1.5 max-sm:pr-1.5"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground max-sm:size-6">
            <CurrentIcon className="size-4" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm leading-tight font-medium text-foreground">{current.node.name}</span>
            <span className="block truncate text-xs leading-tight text-muted-foreground max-lg:hidden">
              {current.pack?.label ?? (current.kind === 'admin' ? 'Administration' : 'Group layer')}
            </span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(70vh,32rem)] w-80 max-w-[calc(100vw-1rem)] gap-0 overflow-y-auto p-1.5">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Switch context</p>
        <ul>
          {rows.map((node) => {
            const href = hrefs.get(node.id) ?? null
            const selected = node.id === currentId
            const accent = isUnitNode(node) ? packs[node.industry].accent : 'group'
            const Icon = CONTEXT_ICONS[accent]
            const body = (
              <>
                {isUnitNode(node) ? (
                  <span
                    data-accent={accent}
                    className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-primary text-primary-foreground"
                  >
                    <Icon className="size-3" aria-hidden />
                  </span>
                ) : null}
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate', node.kind === 'unit' || node.kind === 'outlet' ? 'text-sm' : 'text-sm font-medium')}>
                    {node.name}
                  </span>
                </span>
                {isUnitNode(node) ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {industryName(packs[node.industry])}
                    {node.kind === 'outlet' ? ' outlet' : ''}
                  </span>
                ) : null}
                {selected ? <Check className="size-4 shrink-0 text-primary" aria-hidden /> : null}
              </>
            )
            return (
              <li key={node.id}>
                {href ? (
                  <button
                    type="button"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => {
                      setOpen(false)
                      void navigate(href)
                    }}
                    className={cn(
                      'flex min-h-8 w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-foreground hover:bg-surface-muted max-md:min-h-11',
                      INDENT[node.kind],
                      selected && 'bg-surface-muted',
                    )}
                  >
                    {body}
                  </button>
                ) : (
                  <div className={cn('flex min-h-8 items-center gap-2 py-1 pr-2 text-muted-foreground', INDENT[node.kind])}>{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
