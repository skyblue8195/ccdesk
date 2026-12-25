/**
 * Workspace header — the light strip at the top of the central stage (PLAN_01 §2.3).
 *
 * It answers "what am I looking at right now?" without stealing room from the
 * conversation: the active session's title (double-click to rename inline), the
 * connection badge, the working directory (click opens Explorer), and the model /
 * operator control (`ProviderDialog`).
 *
 * The rename path here is the same IPC (`session:update-meta`) the old prompt-based
 * rename used, so behaviour and persistence are unchanged — only the affordance is
 * inline now.
 */

import { useEffect, useRef, useState } from 'react'
import type { SessionMeta } from '@shared/types'
import { shortPath } from '../../lib/format'
import ModelDock from '../ModelDock'
import type { ModelView } from '../../api'

interface Props {
  session: SessionMeta
  connLabel: string
  connClass: 'ok' | 'warn' | 'err' | 'idle'
  modelView: ModelView | null
  modelLoading: boolean
  onRename: (s: SessionMeta, title: string) => void
  onOpenCwd: (cwd: string) => void
  onOpenModelSelector: () => void
  onProvider: () => void
  onModelInfo: () => void
}

export default function WorkspaceHeader({
  session,
  connLabel,
  connClass,
  modelView,
  modelLoading,
  onRename,
  onOpenCwd,
  onOpenModelSelector,
  onProvider,
  onModelInfo
}: Props): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(session.title)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setDraft(session.title)
    setEditing(false)
  }, [session.id, session.title])

  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])

  const commit = (): void => {
    const next = draft.trim()
    setEditing(false)
    if (!next || next === session.title) {
      setDraft(session.title)
      return
    }
    onRename(session, next)
  }

  return (
    <div className="workspace-header">
      <div className="wh-identity">
        <div className="wh-title-row">
          <span className={'status-badge ' + (connClass === 'idle' ? '' : connClass)}>
            <span className="dot" />
            {connLabel}
          </span>

          {editing ? (
            <input
              ref={inputRef}
              className="wh-title-input"
              value={draft}
              maxLength={120}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commit()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setDraft(session.title)
                  setEditing(false)
                }
              }}
            />
          ) : (
            <span
              className="wh-title editable"
              role="button"
              tabIndex={0}
              title="双击可重命名该会话"
              onDoubleClick={() => setEditing(true)}
              onKeyDown={(e) => {
                if (e.key === 'F2' || (e.key === 'Enter' && e.ctrlKey)) {
                  e.preventDefault()
                  setEditing(true)
                }
              }}
            >
              {session.title}
            </span>
          )}

          {session.taskTitle && (
            <span className="badge-hint" title={'会话级任务：' + session.taskTitle}>
              任务{session.taskDone ? ' · 已完成' : ''}
            </span>
          )}
          {session.fromHistory && <span className="badge-hint">来自历史</span>}
        </div>

        <div className="wh-sub">
          <button
            className="wh-path"
            title={session.cwd + '\n点击在资源管理器中打开'}
            onClick={() => onOpenCwd(session.cwd)}
          >
            {shortPath(session.cwd, 64)}
          </button>
          <span className="dot-sep">·</span>
          <span className="mono" title="原生 Claude Code 会话 ID（--resume 使用）">
            {session.claudeSessionId.slice(0, 8)}
          </span>
        </div>
      </div>

      <div className="wh-actions">
        <ModelDock
          view={modelView}
          loading={modelLoading}
          onOpen={onOpenModelSelector}
          onProvider={onProvider}
          onInfo={onModelInfo}
        />
      </div>
    </div>
  )
}
