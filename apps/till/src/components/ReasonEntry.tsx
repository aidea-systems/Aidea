import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Textarea } from '@/design/ui/textarea'

/** The longest reason the server takes. */
export const REASON_MAX = 500

/**
 * Why something is taken back: a receipt cancelled, a cash movement reversed.
 * The server requires a reason and keeps it for the owner to read.
 *
 * Typing on a tablet in a hurry produces "x". So the usual reasons are one
 * tap each: a tap writes the reason into the box, where it can be changed or
 * added to. Anything else is typed.
 */
export function ReasonEntry({
  id,
  label,
  quickReasons,
  value,
  onChange,
  disabled = false,
  maxLength = REASON_MAX,
}: {
  id: string
  label: string
  quickReasons: readonly string[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  /** The longest reason the server takes here, when it is shorter than a receipt's. */
  maxLength?: number
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-wrap gap-2">
        {quickReasons.map((reason) => (
          <Button
            key={reason}
            type="button"
            variant={value === reason ? 'default' : 'outline'}
            size="touch"
            aria-pressed={value === reason}
            disabled={disabled}
            onClick={() => onChange(reason)}
            data-slot="quick-reason"
          >
            {reason}
          </Button>
        ))}
      </div>
      <Textarea id={id} className="min-h-24 text-lg" maxLength={maxLength} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} />
    </div>
  )
}
