import { CircleCheck, CircleDashed, CircleDot, CircleX, TriangleAlert, type LucideIcon } from 'lucide-react'

/**
 * Status tones. Colour is never the only signal: every tone has a default icon,
 * and the patterns always pair it with a word (spec 4.1).
 */
export type Tone = 'good' | 'warn' | 'bad' | 'neutral' | 'accent'

interface ToneStyle {
  /** Tinted background. Text on it is always the primary text colour. */
  soft: string
  /** Icon and accent-bar colour. */
  icon: string
  /** Solid edge used by bars and markers. */
  edge: string
  defaultIcon: LucideIcon
}

export const TONES: Record<Tone, ToneStyle> = {
  good: { soft: 'bg-good-soft', icon: 'text-good', edge: 'border-good', defaultIcon: CircleCheck },
  warn: { soft: 'bg-warn-soft', icon: 'text-warn', edge: 'border-warn', defaultIcon: TriangleAlert },
  bad: { soft: 'bg-bad-soft', icon: 'text-bad', edge: 'border-bad', defaultIcon: CircleX },
  neutral: {
    soft: 'bg-surface-muted',
    icon: 'text-muted-foreground',
    edge: 'border-border-strong',
    defaultIcon: CircleDashed,
  },
  accent: { soft: 'bg-primary-soft', icon: 'text-primary', edge: 'border-primary', defaultIcon: CircleDot },
}
