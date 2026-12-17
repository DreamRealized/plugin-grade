import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { startTracking } from './lib/track'

// One dark, technical look everywhere: the scan HUD sits on the same dark ground as the rest of the app.
document.documentElement.classList.add('dark')
document.documentElement.style.colorScheme = 'dark'

startTracking()

const root = document.getElementById('root')
if (!root) throw new Error('index.html is missing <div id="root">')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
