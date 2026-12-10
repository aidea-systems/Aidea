import { LoaderCircle } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { FieldValues, UseFormReturn } from 'react-hook-form'

import { Button } from '@/design/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/ui/dialog'
import { Label } from '@/design/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'

import { actionMessage } from './query'

export interface FormDialogProps<Values extends FieldValues> {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** One line on what happens when the form is sent. */
  description: string
  submitLabel: string
  /** A react-hook-form form with its zod resolver. */
  form: UseFormReturn<Values>
  /** Runs the demo action. The dialog closes when it resolves and shows the message when it rejects. */
  onSubmit: (values: Values) => Promise<unknown>
  children: ReactNode
}

/**
 * The dialog every short "report" or "add" form of the modules opens in: a
 * fault, an incident, a task, a handover note. Buttons are 44 px on a phone.
 */
export function FormDialog<Values extends FieldValues>({ open, onOpenChange, title, description, submitLabel, form, onSubmit, children }: FormDialogProps<Values>) {
  const [failure, setFailure] = useState<string | null>(null)
  const busy = form.formState.isSubmitting

  const close = (next: boolean) => {
    if (busy) return
    if (!next) {
      form.reset()
      setFailure(null)
    }
    onOpenChange(next)
  }

  const submit = form.handleSubmit(async (values) => {
    setFailure(null)
    try {
      await onSubmit(values)
      form.reset()
      onOpenChange(false)
    } catch (error) {
      setFailure(actionMessage(error))
    }
  })

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent data-slot="form-dialog" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">{children}</div>
          {failure ? (
            <p role="alert" className="text-sm text-bad">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={busy} className="max-md:h-11">
              Cancel
            </Button>
            <Button type="submit" disabled={busy} className="max-md:h-11">
              {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A labelled form control with its error underneath. Pass the control's id to the render function. */
export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: (props: { id: string; 'aria-invalid': true | undefined; 'aria-describedby': string | undefined }) => ReactNode }) {
  const id = useId()
  const noteId = `${id}-note`
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? noteId : undefined })}
      {error ? (
        <p id={noteId} role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : hint ? (
        <p id={noteId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

/** A select as a form control: one of a short list. */
export function SelectField({
  label,
  value,
  onChange,
  options,
  error,
  hint,
  placeholder = 'Choose',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  error?: string
  hint?: string
  placeholder?: string
}) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(control) => (
        // Always controlled: an empty value shows the placeholder.
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger {...control} className="w-full max-md:h-11">
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Field>
  )
}
