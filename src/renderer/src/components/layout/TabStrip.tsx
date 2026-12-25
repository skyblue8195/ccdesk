/**
 * Multi-session tab strip (kept from v1, PLAN_01 §2.3).
 *
 * The DSH shell adds an activity rail, a sidebar and an inspector around the old
 * workspace, but switching between live sessions is still a first-class action here.
 * The class names (`.tab-strip`, `.tab-scroll`, `.tab`, `.tab-label`, `.tab-close`,
 * `.tab-strip-empty`) are deliberately unchanged — the acceptance suites address
 * them, and the semantics they encode are still exactly right:
 *   - closing a tab removes only THAT session from the workspace,
 *   - no other session's PTY is touched.
 *
 * The view-mode toggle used to live at the right-hand end of this strip; PLAN_01
 * moves it into the title bar (对话 / 分屏 / 终端).
 */

import type { SessionMeta } from '@shared/types'
import { IconClose } from '../icons'

interface Props {
  sessions: SessionMeta[]
  activeId: string | null
  liveIds: string[]
  startingIds: string[]
  onSelect: (id: string) => void
  onCloseTab: (e: React.MouseEvent, s: SessionMeta) => void
}

export default function TabStrip({
  sessions,
  activeId,
  liveIds,
  startingIds,
  onSelect,
  onCloseTab
}: Props): React.JSX.Element {
  const open = sessions
    .filter((s) => !s.archived)
    .slice()
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime()
    })

  return (
    <div className="tab-strip">
      <div className="tab-scroll">
        {open.map((s) => (
          <div
            key={s.id}
            className={'tab' + (s.id === activeId ? ' active' : '')}
            title={s.cwd}
            role="button"
            tabIndex={0}
            onClick={() => onSelect(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelect(s.id)
              }
            }}
          >
            <span
              className={
                'tab-dot ' +
                (startingIds.includes(s.id)
                  ? 'starting'
                  : s.status === 'error'
                    ? 'error'
                    : liveIds.includes(s.id)
                      ? 'running'
                      : '')
              }
            />
            <span className="tab-label">{s.title}</span>
            <button
              className="tab-close"
              title="从工作区移除该对话（不影响其它会话）"
              aria-label={'移除 ' + s.title}
              onClick={(e) => onCloseTab(e, s)}
            >
              <IconClose />
            </button>
          </div>
        ))}
        {open.length === 0 && <span className="tab-strip-empty">暂无打开的对话</span>}
      </div>
    </div>
  )
}
