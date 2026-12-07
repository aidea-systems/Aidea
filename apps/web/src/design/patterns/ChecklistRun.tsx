import { CircleCheck, ClipboardList, TriangleAlert } from 'lucide-react'
import { Fragment, useId } from 'react'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'
import { Checkbox } from '@/design/ui/checkbox'
import { Input } from '@/design/ui/input'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { isChecklistItemDone, isOutOfRange, type ChecklistAnswer, type ChecklistAnswers, type ChecklistItem } from './checklist'
import { resolveStatus, type AsyncStateProps } from './state'

/**
 * One run of a checklist. Used by housekeeping, opening and closing, food
 * safety, venue safety and stock counts (spec 3.3). Tick steps and measured
 * steps (a temperature, a counted quantity) live in the same list.
 */

export interface ChecklistCompletion {
  by: string
  /** Already formatted. */
  at: string
}

export interface ChecklistRunProps extends AsyncStateProps {
  title: string
  /** "Room 214 · Superior Sea View" */
  subtitle?: string
  items: ChecklistItem[]
  answers: ChecklistAnswers
  onAnswersChange: (answers: ChecklistAnswers) => void
  onSubmit?: () => void
  submitLabel?: string
  /** When set, the run is finished and read-only. */
  completion?: ChecklistCompletion
  /**
   * Any part of the list may be submitted: a stock count of some of the items.
   * One answered step is enough, and no step is marked as optional.
   */
  partial?: boolean
  className?: string
}

function describeRange(item: ChecklistItem): string {
  const { min, max } = item.expected ?? {}
  const unit = item.unit ? ` ${item.unit}` : ''
  if (min !== undefined && max !== undefined) return `${min} to ${max}${unit}`
  if (min !== undefined) return `at least ${min}${unit}`
  if (max !== undefined) return `at most ${max}${unit}`
  return ''
}

export function ChecklistRun({
  title,
  subtitle,
  items,
  answers,
  onAnswersChange,
  onSubmit,
  submitLabel = 'Complete checklist',
  completion,
  partial = false,
  status,
  empty,
  error,
  className,
}: ChecklistRunProps) {
  const baseId = useId()
  const resolved = resolveStatus(status, items.length === 0)
  const shell = cn('rounded-lg border border-border bg-surface', className)

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${title}`} className={cn(shell, 'space-y-4 p-4')}>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-1.5 w-full" />
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="flex items-center gap-3">
            <Skeleton className="size-4" />
            <Skeleton className="h-3.5" style={{ width: `${45 + ((index * 17) % 40)}%` }} />
          </div>
        ))}
      </LoadingRegion>
    )
  }
  if (resolved === 'error') {
    return (
      <div className={shell}>
        <ErrorState {...error} />
      </div>
    )
  }
  if (resolved === 'empty') {
    return (
      <div className={shell}>
        <EmptyState
          icon={ClipboardList}
          title="This checklist has no steps"
          description="Steps appear here once a template has been set up."
          {...empty}
        />
      </div>
    )
  }

  const readOnly = Boolean(completion)
  const doneCount = items.filter((item) => isChecklistItemDone(item, answers[item.id])).length
  const requiredLeft = partial
    ? Number(doneCount === 0)
    : items.filter((item) => item.required !== false && !isChecklistItemDone(item, answers[item.id])).length
  const flagged = items.filter((item) => isOutOfRange(item, answers[item.id])).length
  const progress = Math.round((doneCount / items.length) * 100)

  const update = (id: string, answer: ChecklistAnswer) => onAnswersChange({ ...answers, [id]: answer })

  const sections: { name: string | undefined; items: ChecklistItem[] }[] = []
  for (const item of items) {
    const current = sections[sections.length - 1]
    if (current && current.name === item.section) current.items.push(item)
    else sections.push({ name: item.section, items: [item] })
  }

  return (
    <section data-slot="checklist-run" aria-label={title} className={shell}>
      <header className="space-y-3 border-b border-border p-4">
        <div>
          <h3 className="text-lg font-semibold text-foreground">{title}</h3>
          {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
        </div>
        <div className="space-y-1">
          <div
            role="progressbar"
            aria-label="Checklist progress"
            aria-valuemin={0}
            aria-valuemax={items.length}
            aria-valuenow={doneCount}
            aria-valuetext={`${doneCount} of ${items.length} steps done`}
            className="h-1.5 overflow-hidden rounded-full bg-surface-muted"
          >
            <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${progress}%` }} />
          </div>
          <p className="flex justify-between text-xs text-muted-foreground">
            <span>
              {doneCount} of {items.length} done
            </span>
            {flagged > 0 ? (
              <span className="inline-flex items-center gap-1 text-foreground">
                <TriangleAlert className="size-3.5 text-warn" aria-hidden />
                {flagged} outside the expected range
              </span>
            ) : null}
          </p>
        </div>
      </header>

      <div>
        {sections.map((section, sectionIndex) => (
          <Fragment key={section.name ?? `section-${sectionIndex}`}>
            {section.name ? (
              <h4 className="border-b border-border bg-surface-muted px-4 py-1.5 text-xs font-medium text-muted-foreground">
                {section.name}
              </h4>
            ) : null}
            <ul className="divide-y divide-border border-b border-border">
              {section.items.map((item) => {
                const answer = answers[item.id]
                const controlId = `${baseId}-${item.id}`
                const done = isChecklistItemDone(item, answer)
                const outOfRange = isOutOfRange(item, answer)
                const optional = !partial && item.required === false
                const kind = item.kind ?? 'check'

                const text = (
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-base', done && kind === 'check' ? 'text-muted-foreground' : 'text-foreground')}>
                      {item.label}
                      {optional ? <span className="text-muted-foreground"> (optional)</span> : null}
                    </span>
                    {item.hint ? <span className="block text-sm text-muted-foreground">{item.hint}</span> : null}
                    {outOfRange ? (
                      <span role="alert" className="mt-0.5 flex items-center gap-1 text-sm text-foreground">
                        <TriangleAlert className="size-3.5 shrink-0 text-warn" aria-hidden />
                        Outside the expected range ({describeRange(item)})
                      </span>
                    ) : null}
                  </span>
                )

                return (
                  <li key={item.id} data-done={done} data-flagged={outOfRange || undefined}>
                    {kind === 'check' ? (
                      <label
                        htmlFor={controlId}
                        className={cn(
                          'flex min-h-10 items-center gap-3 px-4 py-2 max-md:min-h-12',
                          !readOnly && 'cursor-pointer hover:bg-surface-muted',
                        )}
                      >
                        <Checkbox
                          id={controlId}
                          checked={answer?.done === true}
                          disabled={readOnly}
                          onCheckedChange={(checked) => update(item.id, { ...answer, done: checked === true })}
                          className="max-md:size-5"
                        />
                        {text}
                      </label>
                    ) : (
                      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 max-md:min-h-12">
                        <label htmlFor={controlId} className="flex min-w-0 flex-1 basis-40">
                          {text}
                        </label>
                        <div className="flex items-center gap-2">
                          <Input
                            id={controlId}
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={answer?.value ?? ''}
                            disabled={readOnly}
                            aria-invalid={outOfRange || undefined}
                            onChange={(event) => {
                              const raw = event.target.value
                              update(item.id, { ...answer, value: raw === '' ? null : Number(raw) })
                            }}
                            className="w-24 text-right max-md:h-11"
                          />
                          {item.unit ? <span className="w-8 text-sm text-muted-foreground">{item.unit}</span> : null}
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </Fragment>
        ))}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 p-4">
        {completion ? (
          <p className="flex items-center gap-1.5 text-sm text-foreground">
            <CircleCheck className="size-4 text-good" aria-hidden />
            Completed by {completion.by} · {completion.at}
          </p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {partial
                ? doneCount === 0
                  ? 'Nothing entered yet.'
                  : `${doneCount} of ${items.length} entered. The rest stays as it is.`
                : requiredLeft === 0
                  ? 'All required steps are done.'
                  : `${requiredLeft} required ${requiredLeft === 1 ? 'step' : 'steps'} left`}
            </p>
            {onSubmit ? (
              <Button onClick={onSubmit} disabled={requiredLeft > 0} className="max-md:h-11 max-md:w-full max-md:text-base">
                {submitLabel}
              </Button>
            ) : null}
          </>
        )}
      </footer>
    </section>
  )
}
