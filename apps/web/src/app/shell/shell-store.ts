import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface ShellState {
  /** null follows the breakpoint: expanded on desktop, collapsed on tablet (spec 4.3). */
  sidebarCollapsed: boolean | null
  setSidebarCollapsed: (collapsed: boolean) => void
}

export const useShellStore = create<ShellState>()(
  persist(
    (set) => ({
      sidebarCollapsed: null,
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
    }),
    { name: 'aidea-shell' },
  ),
)
