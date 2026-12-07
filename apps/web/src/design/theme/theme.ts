import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

interface ThemeState {
  preference: ThemePreference
  setPreference: (preference: ThemePreference) => void
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      preference: 'system',
      setPreference: (preference) => set({ preference }),
    }),
    { name: 'aidea-theme' },
  ),
)

const systemDark = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'system') return systemDark() ? 'dark' : 'light'
  return preference
}

function apply(preference: ThemePreference) {
  document.documentElement.classList.toggle('dark', resolveTheme(preference) === 'dark')
}

/** Call once before the first render. Keeps <html class="dark"> in step with the preference. */
export function initTheme() {
  apply(useThemeStore.getState().preference)
  useThemeStore.subscribe((state) => apply(state.preference))
  window
    .matchMedia('(prefers-color-scheme: dark)')
    .addEventListener('change', () => apply(useThemeStore.getState().preference))
}

export function useResolvedTheme(): ResolvedTheme {
  return useThemeStore((state) => resolveTheme(state.preference))
}
