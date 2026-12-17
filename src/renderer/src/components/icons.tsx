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
