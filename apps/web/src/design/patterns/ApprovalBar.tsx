import { zodResolver } from '@hookform/resolvers/zod'
import { Check, LoaderCircle, Undo2, X } from 'lucide-react'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Skeleton } from '@/design/ui/skeleton'
import { Textarea } from '@/design/ui/textarea'

import { LoadingRegion } from './Skeleton'
import { StatusChip } from './StatusChip'
import type { Tone } from './tone'

export type ApprovalDecision = 'approve' | 'reject' | 'request-changes'

export interface ApprovalResult {
  decision: ApprovalDecision
  comment: string
}

export interface ApprovalOutcome extends ApprovalResult {
  by: string
  /** Already formatted. */
  at: string
}

export interface ApprovalBarProps {
  /** What is being decided: "Purchase order PO-1042". Used in accessible names. */
  subject: string
  onDecide: (result: ApprovalResult) => void | Promise<void>
  /** When set, the bar shows the outcome instead of the controls. */
  outcome?: ApprovalOutcome
  loading?: boolean
  className?: string
}

const schema = z
  .object({
    decision: z.enum(['approve', 'reject', 'request-changes']),
    comment: z.string().trim().max(500, 'Keep the comment under 500 characters.'),
  })
  .refine((value) => value.decision === 'approve' || value.comment.length > 0, {
    path: ['comment'],
    message: 'Add a comment so the requester knows what to change.',
  })

type FormValues = z.infer<typeof schema>

const OUTCOME: Record<ApprovalDecision, { label: string; tone: Tone }> = {
  approve: { label: 'Approved', tone: 'good' },
  reject: { label: 'Rejected', tone: 'bad' },
  'request-changes': { label: 'Changes requested', tone: 'warn' },
}

export function ApprovalBar({ subject, onDecide, outcome, loading, className }: ApprovalBarProps) {
  const commentId = useId()
  const errorId = useId()
  const [pending, setPending] = useState<ApprovalDecision | null>(null)
  const [failed, setFailed] = useState(false)
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { decision: 'approve', comment: '' },
  })
  const commentError = form.formState.errors.comment?.message
  const shell = cn('rounded-lg border border-border bg-surface p-4', className)

  if (loading) {
    return (
      <LoadingRegion label="Loading approval" className={cn(shell, 'space-y-3')}>
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-16 w-full" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-36" />
          <Skeleton className="h-8 w-20" />
        </div>
      </LoadingRegion>
    )
  }

  if (outcome) {
    const display = OUTCOME[outcome.decision]
    return (
      <div data-slot="approval-bar" data-state="decided" className={cn(shell, 'space-y-2')}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip label={display.label} tone={display.tone} />
          <p className="text-sm text-muted-foreground">
            {outcome.by} · {outcome.at}
          </p>
        </div>
        {outcome.comment ? <p className="text-base text-foreground">{outcome.comment}</p> : null}
      </div>
    )
  }

  const decide = (decision: ApprovalDecision) => {
    form.setValue('decision', decision)
    void form.handleSubmit(async (values) => {
      setPending(decision)
      setFailed(false)
      try {
        await onDecide(values)
      } catch {
        setFailed(true)
      } finally {
        setPending(null)
      }
    })()
  }

  const busy = pending !== null
  const spinner = <LoaderCircle className="animate-spin" aria-hidden />

  return (
    <form
      data-slot="approval-bar"
      data-state="open"
      aria-label={`Decision on ${subject}`}
      onSubmit={(event) => event.preventDefault()}
      className={cn(shell, 'space-y-3')}
    >
      <div className="space-y-1.5">
        <Label htmlFor={commentId}>Comment</Label>
        <Textarea
          id={commentId}
          rows={2}
          placeholder="Optional when approving. Required to reject or request changes."
          aria-invalid={commentError ? true : undefined}
          aria-describedby={commentError ? errorId : undefined}
          disabled={busy}
          {...form.register('comment')}
        />
        {commentError ? (
          <p id={errorId} role="alert" className="text-sm text-bad">
            {commentError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => decide('approve')} disabled={busy} className="max-md:h-11 max-md:flex-1">
          {pending === 'approve' ? spinner : <Check aria-hidden />}
          Approve
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => decide('request-changes')}
          disabled={busy}
          className="max-md:h-11 max-md:flex-1"
        >
          {pending === 'request-changes' ? spinner : <Undo2 aria-hidden />}
          Request changes
        </Button>
        <Button
          type="button"
          variant="destructive"
          onClick={() => decide('reject')}
          disabled={busy}
          className="max-md:h-11 max-md:flex-1"
        >
          {pending === 'reject' ? spinner : <X aria-hidden />}
          Reject
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-bad">
          The decision was not saved. Try again.
        </p>
      ) : null}
    </form>
  )
}
