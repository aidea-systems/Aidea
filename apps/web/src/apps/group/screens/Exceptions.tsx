import { useState } from 'react'

import { GROUP_SCREEN_LABELS } from '@/core/access'
import { useOrg } from '@/core/context'
import { demoNow, formatAge } from '@/core/format'
import { ExceptionList, PageHeader, StatusChip, type ExceptionItem, type ExceptionSeverity } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'

import { useOpenExceptions } from '@/modules/shared'

const ALL = '__all'
const SEVERITIES: { value: ExceptionSeverity; label: string; many: string; tone: 'bad' | 'warn' | 'neutral' }[] = [
  { value: 'critical', label: 'Critical', many: 'critical', tone: 'bad' },
  { value: 'warning', label: 'Warning', many: 'warnings', tone: 'warn' },
  { value: 'info', label: 'Note', many: 'notes', tone: 'neutral' },
]

/**
 * Exceptions (spec 8.2): one feed across the group, most severe first, with
 * filters for company, unit and severity. Each opens the screen that deals
 * with it. The feed holds what the user may see; the rest is absent.
 *
 * As built, on the server's findings (apps/api, GET /v1/exceptions): the till
 * and the hotel's records. Each is found when the list is read, so dealing with
 * the record makes it go away. A finding whose screen has not moved into this
 * app opens the venue.
 */
export function Exceptions() {
  const org = useOrg()
  const exceptions = useOpenExceptions()
  const [company, setCompany] = useState(ALL)
  const [unit, setUnit] = useState(ALL)
  const [severity, setSeverity] = useState(ALL)

  /** The company a unit or outlet belongs to. */
  const companyOf = (unitId: string): string | undefined => {
    let node = org.byId.get(unitId)
    while (node && node.kind !== 'company') node = node.parentId ? org.byId.get(node.parentId) : undefined
    return node?.id
  }

  // The filters offer the places that have something open, in the order of the organization.
  const unitIds = new Set(exceptions.entries.map((entry) => entry.unitId))
  const units = org.nodes.filter((node) => unitIds.has(node.id))
  const companyIds = new Set(units.map((node) => companyOf(node.id)))
  const companies = org.nodes.filter((node) => companyIds.has(node.id))
  const unitOptions = units.filter((node) => company === ALL || companyOf(node.id) === company)

  const visible = exceptions.entries.filter(
    (entry) => (company === ALL || companyOf(entry.unitId) === company) && (unit === ALL || entry.unitId === unit) && (severity === ALL || entry.severity === severity),
  )
  const filtering = company !== ALL || unit !== ALL || severity !== ALL
  const clear = () => {
    setCompany(ALL)
    setUnit(ALL)
    setSeverity(ALL)
  }

  const now = demoNow()
  const items: ExceptionItem[] = visible.map((entry) => ({
    id: entry.id,
    severity: entry.severity,
    sentence: entry.sentence,
    location: `${org.byId.get(entry.unitId)?.name ?? 'Unknown unit'} · ${entry.screen}`,
    age: formatAge(entry.at, now),
    href: entry.href,
  }))

  const ready = exceptions.status === 'ready'
  const total = exceptions.entries.length
  const summary = !ready ? org.root.name : total === 0 ? `${org.root.name} · nothing open` : `${org.root.name} · ${total} open in ${unitIds.size} ${unitIds.size === 1 ? 'unit' : 'units'}`

  return (
    <div data-slot="exceptions" className="space-y-6">
      <PageHeader
        title={GROUP_SCREEN_LABELS.exceptions}
        context={summary}
        meta={
          ready && total > 0 ? (
            <span className="flex flex-wrap items-center gap-1.5">
              {SEVERITIES.map((entry) => {
                const count = exceptions.entries.filter((exception) => exception.severity === entry.value).length
                return count > 0 ? <StatusChip key={entry.value} label={`${count} ${count === 1 ? entry.label.toLowerCase() : entry.many}`} tone={entry.tone} /> : null
              })}
            </span>
          ) : undefined
        }
      />

      <div className="rounded-lg border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <Select
            value={company}
            onValueChange={(value) => {
              setCompany(value)
              // A unit of another company cannot stay selected.
              if (unit !== ALL && value !== ALL && companyOf(unit) !== value) setUnit(ALL)
            }}
            disabled={!ready}
          >
            <SelectTrigger aria-label="Company" className="min-w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Company: all</SelectItem>
              {companies.map((node) => (
                <SelectItem key={node.id} value={node.id}>
                  {node.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={unit} onValueChange={setUnit} disabled={!ready}>
            <SelectTrigger aria-label="Unit" className="min-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Unit: all</SelectItem>
              {unitOptions.map((node) => (
                <SelectItem key={node.id} value={node.id}>
                  {node.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={severity} onValueChange={setSeverity} disabled={!ready}>
            <SelectTrigger aria-label="Severity" className="min-w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Severity: all</SelectItem>
              {SEVERITIES.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {ready && filtering ? (
            <p className="ml-auto text-sm text-muted-foreground" aria-live="polite">
              {visible.length} of {total}
            </p>
          ) : null}
        </div>

        <ExceptionList
          label="Open exceptions"
          items={items}
          status={ready ? undefined : exceptions.status}
          error={{ title: 'The exceptions could not be loaded', message: 'Nothing was lost. Try again.', onRetry: exceptions.retry }}
          empty={
            filtering
              ? {
                  title: 'No exceptions match these filters',
                  description: 'Try another company, unit or severity.',
                  action: (
                    <Button variant="outline" onClick={clear}>
                      Clear filters
                    </Button>
                  ),
                }
              : { title: 'Nothing needs attention', description: 'Exceptions appear here when something in the records of a venue needs someone: a receipt not fiscalized, a guest not registered, a bill left open, a drawer that did not count right.' }
          }
        />
      </div>
    </div>
  )
}
