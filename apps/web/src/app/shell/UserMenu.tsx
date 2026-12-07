import { LogOut, Monitor, Moon, Sun } from 'lucide-react'
import { toast } from 'sonner'

import { usePersona } from '@/core/access'
import { useThemeStore, type ThemePreference } from '@/design/theme/theme'
import { Avatar, AvatarFallback } from '@/design/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/design/ui/dropdown-menu'
import { signOut } from '@/data/repositories'

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
]

/** "AM" from "Ana Marić", "O" from "owner@example.com". */
const initials = (name: string) =>
  name
    .split(/[\s@]+/)
    .slice(0, name.includes('@') ? 1 : 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')

/**
 * User menu: who is signed in, theme, sign out (spec 5.1).
 *
 * The original also switches between demo personas and resets the demo data
 * here. This app has one real user per session and no demo data, so neither exists.
 */
export function UserMenu() {
  const persona = usePersona()
  const theme = useThemeStore((state) => state.preference)
  const setTheme = useThemeStore((state) => state.setPreference)

  const leave = async () => {
    try {
      // The session store hears about it and the shell returns to the sign-in screen.
      await signOut()
    } catch {
      toast.error('Signing out did not complete. Try again.')
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="user-menu-trigger"
          aria-label={`User menu: ${persona.name}, ${persona.label}`}
          className="flex size-9 shrink-0 items-center justify-center rounded-full max-md:size-11"
        >
          <Avatar className="size-8">
            <AvatarFallback className="bg-surface-muted text-xs font-medium text-foreground">{initials(persona.name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="space-y-0.5 font-normal">
          <p className="truncate text-sm font-medium text-foreground">{persona.name}</p>
          <p className="text-xs text-muted-foreground" data-slot="persona-label">
            {persona.label}
          </p>
          <p className="text-xs text-muted-foreground">{persona.summary}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as ThemePreference)}>
          {THEMES.map((entry) => (
            <DropdownMenuRadioItem key={entry.value} value={entry.value} className="max-md:min-h-11">
              <entry.icon aria-hidden />
              {entry.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void leave()} className="max-md:min-h-11">
          <LogOut aria-hidden />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
