/** One accent per context (spec 4.1). The values live in tokens.css as --accent-<token>. */
export const ACCENT_TOKENS = ['group', 'hotel', 'cafe', 'restaurant', 'nightclub'] as const

export type AccentToken = (typeof ACCENT_TOKENS)[number]

/** CSS colour for an accent, for the few places that show an accent other than the current one. */
export const accentVar = (accent: AccentToken) => `var(--accent-${accent})`
