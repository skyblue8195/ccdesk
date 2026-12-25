/**
 * Tiny inline icon set (stroke-based, currentColor).
 *
 * Deliberately independent artwork — nothing copied from another product's assets.
 * Every icon inherits `currentColor` so theming is free.
 */

import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement>

function Base({ children, ...rest }: P & { children: React.ReactNode }): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}

export const IconPlus = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M12 5v14M5 12h14" />
  </Base>
)

export const IconSearch = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </Base>
)

export const IconChat = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-5.5A8 8 0 0 1 3 12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z" />
  </Base>
)

export const IconTask = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />
  </Base>
)

export const IconFolder = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
  </Base>
)

export const IconCaret = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="m6 9 6 6 6-6" />
  </Base>
)

export const IconClose = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Base>
)

export const IconPin = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z" />
    <path d="M12 14v7" />
  </Base>
)

export const IconGear = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
  </Base>
)

export const IconHistory = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Base>
)

export const IconSidebar = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M9 4v16" />
  </Base>
)

export const IconChevronUp = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="m6 15 6-6 6 6" />
  </Base>
)

export const IconArchive = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="4" rx="1" />
    <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4" />
  </Base>
)

export const IconStop = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <rect x="9" y="9" width="6" height="6" rx="1" />
  </Base>
)

export const IconPlay = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M10 9.2 15.5 12 10 14.8Z" />
  </Base>
)

export const IconInfo = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </Base>
)

export const IconExternal = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M14 4h6v6M20 4l-8 8" />
    <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
  </Base>
)

/* ------------------------------------------------------- PLAN_01 additions */

/** Activity rail: files / workspace browser. */
export const IconFiles = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 9h18M9 9v11" />
  </Base>
)

/** Activity rail: history + session tasks. */
export const IconList = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M8 6h13M8 12h13M8 18h13" />
    <path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" />
  </Base>
)

/** Activity rail: operators / settings hub. */
export const IconPlug = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M9 3v5M15 3v5" />
    <path d="M6 8h12v4a6 6 0 0 1-12 0Z" />
    <path d="M12 18v3" />
  </Base>
)

/** View mode: chat surface only. */
export const IconChatMode = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="M7 10h10M7 14h6" />
  </Base>
)

/** View mode: chat + terminal side by side. */
export const IconSplit = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="M12 5v14" />
  </Base>
)

/** View mode: native terminal only. */
export const IconTerminalMode = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="m7 10 2.5 2L7 14M12 14.5h5" />
  </Base>
)

/** Window controls (drawn thicker: they are 10px glyphs, not 24px icons). */
export const IconWinMin = (p: P): React.JSX.Element => (
  <Base strokeWidth="1.4" {...p}>
    <path d="M5 12h14" />
  </Base>
)

export const IconWinMax = (p: P): React.JSX.Element => (
  <Base strokeWidth="1.4" {...p}>
    <rect x="5.5" y="5.5" width="13" height="13" rx="1.5" />
  </Base>
)

export const IconWinRestore = (p: P): React.JSX.Element => (
  <Base strokeWidth="1.4" {...p}>
    <rect x="4.5" y="7.5" width="11" height="11" rx="1.5" />
    <path d="M8.5 7.5V6a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 19.5 6v8A1.5 1.5 0 0 1 18 15.5h-1.5" />
  </Base>
)

export const IconWinClose = (p: P): React.JSX.Element => (
  <Base strokeWidth="1.4" {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Base>
)

/** Checked state for a completed session task. */
export const IconCheck = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Base>
)

/** Toggle the right inspector panel. */
export const IconPanelRight = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M15 4v16" />
  </Base>
)

/* ---------------------------------------------------------- PLAN_03 additions */

export const IconRefresh = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M20 11a8 8 0 1 0-2.3 6.4" />
    <path d="M20 5v6h-6" />
  </Base>
)

export const IconGitBranch = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="7" cy="5" r="2.4" />
    <circle cx="7" cy="19" r="2.4" />
    <circle cx="17" cy="12" r="2.4" />
    <path d="M7 7.4v9.2M17 12H9.5a2.5 2.5 0 0 1-2.5-2.5V9.4" />
  </Base>
)

export const IconFile = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
  </Base>
)

export const IconAt = (p: P): React.JSX.Element => (
  <Base {...p}>
    <circle cx="12" cy="12" r="3.6" />
    <path d="M15.6 12v1.6a2.4 2.4 0 0 0 4.8 0V12a8.4 8.4 0 1 0-3.3 6.6" />
  </Base>
)

export const IconDockRight = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M14 4v16" />
    <path d="m6.5 12 3-3m-3 3 3 3" />
  </Base>
)

export const IconDockBottom = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 14h18" />
    <path d="m12 17.5-3-3m3 3 3-3" />
  </Base>
)

export const IconDockStage = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <rect x="6.5" y="7.5" width="11" height="9" rx="1.5" />
  </Base>
)

export const IconWarn = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M12 4.5 2.8 20h18.4Z" />
    <path d="M12 10v4.4M12 17.3v.2" />
  </Base>
)

export const IconSkill = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M12 3.5 14.4 9l6 .7-4.4 4.1 1.2 5.9L12 16.8 6.8 19.7 8 13.8 3.6 9.7l6-.7Z" />
  </Base>
)

export const IconPlugSmall = (p: P): React.JSX.Element => (
  <Base {...p}>
    <path d="M9 3v5M15 3v5" />
    <path d="M6.5 8h11v3a5.5 5.5 0 0 1-11 0Z" />
    <path d="M12 16.5V21" />
  </Base>
)

export const IconCopy = (p: P): React.JSX.Element => (
  <Base {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
  </Base>
)
