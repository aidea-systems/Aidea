import { Delete } from 'lucide-react'

import { Button } from '@/design/ui/button'
import { text } from '@/text'

/**
 * Ten digits and a way back, in keys big enough for a thumb. Used for a PIN
 * and for cash. `onDoubleZero` adds the "00" key that a cash amount wants and
 * a PIN does not.
 */
export function Keypad({
  onDigit,
  onBackspace,
  onDoubleZero,
  disabled = false,
}: {
  onDigit: (digit: number) => void
  onBackspace: () => void
  onDoubleZero?: () => void
  disabled?: boolean
}) {
  const key = 'h-16 text-2xl font-medium'
  return (
    <div className="grid grid-cols-3 gap-2" data-slot="keypad">
      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
        <Button key={digit} type="button" variant="outline" className={key} disabled={disabled} onClick={() => onDigit(digit)}>
          {digit}
        </Button>
      ))}
      {onDoubleZero ? (
        <Button type="button" variant="outline" className={key} disabled={disabled} onClick={onDoubleZero}>
          00
        </Button>
      ) : (
        <span aria-hidden />
      )}
      <Button type="button" variant="outline" className={key} disabled={disabled} onClick={() => onDigit(0)}>
        0
      </Button>
      <Button type="button" variant="outline" className={key} disabled={disabled} onClick={onBackspace} aria-label={text.keypad.backspace}>
        <Delete className="size-6" aria-hidden />
      </Button>
    </div>
  )
}
