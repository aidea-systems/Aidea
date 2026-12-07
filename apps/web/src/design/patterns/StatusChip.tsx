import type { LucideIcon } from 'lucide-react'

import { cn } from '@/design/lib/utils'

import { TONES, type Tone } from './tone'

export interface StatusChipProps {
  /** The word. Always shown: status is never colour alone. */
  label: string
  tone?: Tone
  /** Overrides the tone's default icon. */
  icon?: LucideIcon
  size?: 'sm' | 'md'
  className?: string
}

export function StatusChip({ label, tone = 'neutral', icon, size = 'md', className }: StatusChipProps) {
  const style = TONES[tone]
  const Icon = icon ?? style.defaultIcon
  return (
    <span
      data-slot="status-chip"
      data-tone={tone}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md font-medium whitespace-nowrap text-foreground',
        size === 'md' ? 'h-6 px-2 text-xs' : 'h-5 px-1.5 text-xs',
        style.soft,
        className,
      )}
    >
      <Icon className={cn('size-3.5 shrink-0', style.icon)} aria-hidden />
      {label}
    </span>
  )
}
