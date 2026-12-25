import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
// Tokens first: the light/dark palettes must exist before any rule resolves a var.
import './styles/tokens.css'
import './styles/global.css'
import '@xterm/xterm/css/xterm.css'

const container = document.getElementById('root')
if (!container) throw new Error('#root missing')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
