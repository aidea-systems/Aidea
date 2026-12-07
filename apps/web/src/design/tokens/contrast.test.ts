import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { ACCENT_TOKENS } from './accent'

/**
 * WCAG AA check of the colour tokens (spec 4.1, acceptance 11). It reads
 * tokens.css, so the test and the application can never disagree.
 *
 *   4.5 : 1  text
 *   3 : 1    icons, focus rings and the boundary of form controls
 */

type Rgb = [number, number, number]
type Tokens = Record<string, string>

const css = readFileSync(fileURLToPath(new URL('./tokens.css', import.meta.url)), 'utf8')

function block(selector: string): Tokens {
  const start = css.indexOf(`${selector} {`)
  if (start === -1) throw new Error(`No ${selector} block in tokens.css`)
  const body = css.slice(start, css.indexOf('}', start))
  const tokens: Tokens = {}
  for (const match of body.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)) tokens[match[1]] = match[2]
  return tokens
}

const light = block(':root')
const dark = { ...light, ...block('.dark') }

const rgb = (hex: string): Rgb => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16)) as Rgb

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((value) => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

/** color-mix(in srgb, a share, b): the same maths the browser does for --primary-hover and --primary-soft. */
function mix(a: string, share: number, b: string): string {
  const [x, y] = [rgb(a), rgb(b)]
  return `#${x.map((value, index) => Math.round(value * share + y[index] * (1 - share)).toString(16).padStart(2, '0')).join('')}`
}

const TEXT = 4.5
const NON_TEXT = 3
const SURFACES = ['bg', 'surface', 'surface-muted']
const STATUSES = ['good', 'warn', 'bad']

describe.each([
  ['light', light],
  ['dark', dark],
])('%s theme meets WCAG AA', (_name, t) => {
  it('defines every token', () => {
    const expected = [
      ...SURFACES, 'border', 'border-strong', 'text', 'text-muted', 'on-accent',
      ...ACCENT_TOKENS.map((accent) => `accent-${accent}`),
      ...STATUSES.flatMap((status) => [status, `${status}-soft`]),
    ]
    for (const name of expected) expect(t[name], name).toMatch(/^#[0-9a-fA-F]{6}$/)
  })

  it.each(SURFACES)('primary and secondary text on --%s', (surface) => {
    expect(contrast(t.text, t[surface])).toBeGreaterThanOrEqual(TEXT)
    expect(contrast(t['text-muted'], t[surface])).toBeGreaterThanOrEqual(TEXT)
  })

  it.each(ACCENT_TOKENS)('accent "%s" as link text, active navigation, button and focus ring', (accent) => {
    const colour = t[`accent-${accent}`]
    // Links on every surface; active navigation is accent text on --surface-muted.
    for (const surface of SURFACES) expect(contrast(colour, t[surface]), surface).toBeGreaterThanOrEqual(TEXT)
    // Primary button: --on-accent on the accent, at rest and on hover.
    expect(contrast(t['on-accent'], colour)).toBeGreaterThanOrEqual(TEXT)
    expect(contrast(t['on-accent'], mix(colour, 0.88, t.text))).toBeGreaterThanOrEqual(TEXT)
    // Selected rows and scheduler bars: primary text on the 10% tint, accent icon on the tint.
    const soft = mix(colour, 0.1, t.surface)
    expect(contrast(t.text, soft)).toBeGreaterThanOrEqual(TEXT)
    expect(contrast(colour, soft)).toBeGreaterThanOrEqual(NON_TEXT)
    // Focus ring against the page and cards.
    expect(contrast(colour, t.bg)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(contrast(colour, t.surface)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it.each(STATUSES)('status "%s" as text, and as a chip', (status) => {
    const colour = t[status]
    for (const surface of SURFACES) expect(contrast(colour, t[surface]), surface).toBeGreaterThanOrEqual(TEXT)
    // Chips: the word is in --text on the soft background, the icon carries the colour.
    expect(contrast(t.text, t[`${status}-soft`])).toBeGreaterThanOrEqual(TEXT)
    expect(contrast(colour, t[`${status}-soft`])).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it('form controls have a visible boundary', () => {
    expect(contrast(t['border-strong'], t.bg)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(contrast(t['border-strong'], t.surface)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it('tooltips, which invert the theme, stay readable', () => {
    expect(contrast(t.bg, t.text)).toBeGreaterThanOrEqual(TEXT)
  })
})
