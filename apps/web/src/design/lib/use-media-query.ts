import { useCallback, useSyncExternalStore } from 'react'

/** Layout breakpoints (spec 4.3). Phone below 768, tablet to 1279, desktop from 1280. */
export const MEDIA = {
  phone: '(max-width: 767.98px)',
  desktop: '(min-width: 1280px)',
} as const

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false)
}
