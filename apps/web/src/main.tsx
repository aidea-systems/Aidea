import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import './index.css'
import { App } from './app/App'
import { readySoundOnFirstTouch } from './core/notifications/sound'
import { initTheme } from './design/theme/theme'

initTheme()
// Before anything is shown, so that signing in already counts as the touch a browser asks for before the bell may sound.
readySoundOnFirstTouch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
