import { appendDigit, appendDoubleZero, formatMoney, removeDigit } from '@/domain/amount'

import { Keypad } from './Keypad'

/** An amount of cash, typed the way a card terminal takes it: 5, 0, 0, 0 is 50.00. */
export function CashEntry({
  label,
  amount,
  currency,
  onChange,
  disabled = false,
}: {
  label: string
  amount: number
  currency: string
  onChange: (amount: number) => void
  disabled?: boolean
}) {
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-border-strong bg-background px-4 py-3">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-right text-4xl font-semibold tabular-nums tracking-tight text-foreground" aria-live="polite" data-slot="cash-amount">
          {formatMoney(amount, currency)}
        </p>
      </div>
      <Keypad
        disabled={disabled}
        onDigit={(digit) => onChange(appendDigit(amount, digit))}
        onDoubleZero={() => onChange(appendDoubleZero(amount))}
        onBackspace={() => onChange(removeDigit(amount))}
      />
    </div>
  )
}
