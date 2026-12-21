/**
 * The bell's sound: a short tone made by the browser itself, so there is no
 * file to load, and a switch that this device remembers.
 *
 * A browser lets a page make a sound only after someone has touched the
 * page. Until then `chime` does nothing and says so.
 */

const SWITCH_KEY = 'aidea-notification-sound'

function remembered(): boolean {
  try {
    return window.localStorage.getItem(SWITCH_KEY) !== 'off'
  } catch {
    return true
  }
}

let on = remembered()

/** On unless this device switched it off. A browser that keeps nothing has it on until the page is closed. */
export const isSoundOn = (): boolean => on

export function setSoundOn(next: boolean): void {
  on = next
  try {
    if (next) window.localStorage.removeItem(SWITCH_KEY)
    else window.localStorage.setItem(SWITCH_KEY, 'off')
  } catch {
    // A browser that keeps nothing: the switch holds until the page is closed.
  }
}

let context: AudioContext | null = null

/**
 * Readies the sound at the first touch or key. Called once, when the app
 * starts (`main.tsx`), so that typing a password at sign-in already counts.
 */
export function readySoundOnFirstTouch(): void {
  if (typeof AudioContext === 'undefined') return
  const ready = () => {
    context ??= new AudioContext()
    void context.resume()
    window.removeEventListener('pointerdown', ready)
    window.removeEventListener('keydown', ready)
  }
  window.addEventListener('pointerdown', ready)
  window.addEventListener('keydown', ready)
}

/** Notes in hertz, each a little over a tenth of a second. */
const TUNES = {
  new: [659.25, 880],
  urgent: [880, 1318.5, 880, 1318.5],
} as const
const NOTE_SECONDS = 0.13
const LOUDNESS = 0.16

/**
 * Plays the tone for something new, or the longer one for something urgent.
 * False when the browser does not allow a sound yet: nobody has touched the
 * page since it opened.
 */
export function chime(kind: keyof typeof TUNES): boolean {
  if (context === null || context.state !== 'running') return false
  const start = context.currentTime + 0.02
  TUNES[kind].forEach((frequency, index) => {
    if (context === null) return
    const from = start + index * NOTE_SECONDS
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime(0.0001, from)
    gain.gain.exponentialRampToValueAtTime(LOUDNESS, from + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, from + NOTE_SECONDS)
    oscillator.connect(gain).connect(context.destination)
    oscillator.start(from)
    oscillator.stop(from + NOTE_SECONDS + 0.02)
  })
  return true
}
