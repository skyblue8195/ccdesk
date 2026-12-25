/**
 * The 48px primary navigation rail (PLAN_01 §2.3).
 *
 * Four destinations, one per region of the workbench:
 *   会话 / 工作区文件 / 任务与历史 / 运营商与配置
 *
 * Buttons are deliberately ICON-ONLY (no text node): the label lives in `title` +
 * `aria-label`. That keeps the rail visually quiet and, just as importantly, keeps
 * text-based acceptance lookups (e.g. "the first control whose text contains 任务")
 * pointed at the real labelled control in the sidebar rather than at this rail.
 */

import type { ReactNode } from 'react'
import { IconChat, IconFiles, IconList, IconPlug } from '../icons'

export type ActivityKey = 'chats' | 'files' | 'tasks' | 'providers'

interface Props {
  active: ActivityKey
  /** Live PTY count for the badge on 会话 (0 hides the badge). */
  liveCount: number
  /** Sessions currently in the error state, shown as a red badge. */
  errorCount: number
  onPick: (k: ActivityKey) => void
  /** Extra bottom-anchored controls (theme toggle, about). */
  footer?: ReactNode
}

const ITEMS: Array<{ k: ActivityKey; label: string; hint: string; Icon: typeof IconChat }> = [
  { k: 'chats', label: '会话', hint: 'Ctrl+1', Icon: IconChat },
  { k: 'files', label: '工作区文件', hint: 'Ctrl+2', Icon: IconFiles },
  { k: 'tasks', label: '任务与历史', hint: 'Ctrl+3', Icon: IconList },
  { k: 'providers', label: '运营商与配置', hint: 'Ctrl+4', Icon: IconPlug }
]

export default function ActivityBar({
  active,
  liveCount,
  errorCount,
  onPick,
  footer
}: Props): React.JSX.Element {
  return (
    <aside className="activity-bar" aria-label="主导航">
      {ITEMS.map(({ k, label, hint, Icon }) => {
        const badge = k === 'chats' ? liveCount : 0
        const badgeErr = k === 'chats' && errorCount > 0
        return (
          <button
            key={k}
            className={'ab-item' + (active === k ? ' on' : '')}
            title={`${label}（${hint}）`}
            aria-label={label}
            aria-current={active === k ? 'true' : undefined}
            onClick={() => onPick(k)}
          >
            <Icon width={17} height={17} />
            {badge > 0 && (
              <span className={'ab-badge' + (badgeErr ? ' err' : '')} title={`${badge} 个活跃进程`}>
                {badge > 9 ? '9+' : badge}
              </span>
            )}
          </button>
        )
      })}
      <div className="ab-spacer" />
      {footer}
    </aside>
  )
}
