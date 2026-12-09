/**
 * The clock the screens read. In the original frontend this is the demo
 * clock, which a "?now=" in the address can fix to a chosen moment; here it
 * is simply the present. The name is kept so that screens move in unchanged.
 */
export function demoNow(): Date {
  return new Date()
}

/** Always false here: nothing can fix the clock. Kept for the screens that ask. */
export const isDemoClockFixed = () => false
