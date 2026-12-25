/**
 * 变更 (Git Diff) pane — PLAN_03 §2.2.1.
 *
 * Shows the session's real working-directory changes, grouped by whether they are in
 * the index, and renders the selected file's unified diff in red/green. Everything is
 * read from the real `git` binary on the main side; a directory outside a repository,
 * an ignored file and a binary file each get their own honest line instead of a
 * plausible-looking empty diff.
 *
 * The three shortcuts map onto things that genuinely exist:
 *   在资源管理器定位  -> main resolves the path and asks the shell to reveal it;
 *   复制文件路径      -> the renderer copies the relative path (no path is invented);
 *   让 CC 审查当前变更 -> text is pushed into the Composer, which writes to the SAME
 *                        PTY the terminal uses. ClaudeDesk does not review anything
 *                        itself and does not send anything on the user's behalf.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { GitChange, GitDiff, GitStatus } from '@shared/types'
import { api } from '../../api'
import DiffView, { type DiffLayout } from './DiffView'
import { IconAt, IconCopy, IconFolder, IconRefresh, IconWarn } from '../icons'

interface Props {
  sessionId: string
  cwd: string
  status: GitStatus | null
  loading: boolean
  error: string | null
  onRefresh: (force: boolean) => void
  /** Push text into the Composer (same PTY the native terminal writes to). */
  onCompose: (text: string) => void
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
}

/** The review prompt offered to the CLI. The user still presses Enter. */
const REVIEW_PROMPT =
  '请审查当前工作区未提交的变更（可运行 git status / git diff 查看），指出其中的缺陷、风险与不一致之处；先不要修改文件。'

const MARK_CLASS: Record<string, string> = {
  '??': 'new',
  A: 'new',
  M: 'mod',
  D: 'del',
  R: 'mod',
  C: 'mod',
  U: 'conflict'
}

export default function DiffPane({
  sessionId,
  cwd,
  status,
  loading,
  error,
  onRefresh,
  onCompose,
  onToast
}: Props): React.JSX.Element {
  const [selected, setSelected] = useState<{ rel: string; staged: boolean } | null>(null)
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [layout, setLayout] = useState<DiffLayout>('unified')
  const [folded, setFolded] = useState(false)

  const staged = useMemo(
    () => (status?.changes || []).filter((c) => c.staged),
    [status]
  )
  const unstaged = useMemo(
    () => (status?.changes || []).filter((c) => c.unstaged),
    [status]
  )
  const total = status?.changes.length ?? 0

  // Keep a sensible selection: the first changed file, and a live file after it is fixed.
  useEffect(() => {
    if (total === 0) {
      setSelected(null)
      return
    }
    setSelected((cur) => {
      if (cur) {
        const still = status?.changes.some((c) => c.rel === cur.rel)
        if (still) return cur
      }
      const first = staged[0] || unstaged[0]
      if (!first) return null
      return { rel: first.rel, staged: first.staged && !first.unstaged }
    })
  }, [status, staged, unstaged, total])

  /**
   * Read the selected file's diff.
   *
   * Depends on the `status` OBJECT, not just on the selection: the watcher ping produces
   * a fresh status, which is exactly the signal that a file on disk changed — so the
   * diff on screen follows the CLI's edits without the user pressing refresh.
   */
  useEffect(() => {
    if (!selected) {
      setDiff(null)
      setDiffError(null)
      return
    }
    let alive = true
    setDiffLoading(true)
    void (async () => {
      const r = await api.gitDiff(sessionId, selected.rel, selected.staged)
      if (!alive) return
      if (r.ok) {
        setDiff(r.data)
        setDiffError(null)
      } else {
        setDiff(null)
        setDiffError(r.error)
      }
      setDiffLoading(false)
    })()
    return () => {
      alive = false
    }
  }, [sessionId, selected, status])

  const reveal = useCallback(
    (rel: string) => void api.revealInFolder(sessionId, rel),
    [sessionId]
  )
  const copyPath = useCallback(
    (rel: string): void => {
      void navigator.clipboard.writeText(rel).then(
        () => onToast('ok', `已复制相对路径：${rel}`),
        () => onToast('err', '复制失败（剪贴板不可用）')
      )
    },
    [onToast]
  )
  const insertPath = useCallback(
    (rel: string): void => {
      onCompose(`@${rel} `)
      onToast('info', '已把该文件作为 @ 引用插入输入框（回车才会送出）。')
    },
    [onCompose, onToast]
  )

  if (error) {
    return (
      <div className="slot-note">
        <strong>
          <IconWarn width={13} height={13} /> 无法读取 Git 状态
        </strong>
        <span>{error}</span>
        <div className="slot-row">
          <button className="btn ghost" onClick={() => onRefresh(true)}>
            重试
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="insp-pane">
      <div className="insp-bar">
        <span className="insp-bar-title">
          变更 <span className={'insp-count' + (total > 0 ? ' on' : '')}>{total}</span>
        </span>
        {status?.isRepo && status.branch && (
          <span className="insp-branch" title={status.upstream ? `上游 ${status.upstream}` : '无上游分支'}>
            {status.branch}
            {status.detached ? '（游离）' : ''}
            {status.ahead > 0 && <span className="insp-ab">↑{status.ahead}</span>}
            {status.behind > 0 && <span className="insp-ab">↓{status.behind}</span>}
          </span>
        )}
        <div className="spacer" />
        <div className="seg seg-tight">
          {(['unified', 'split'] as const).map((m) => (
            <button
              key={m}
              className={'seg-btn' + (layout === m ? ' active' : '')}
              title={m === 'unified' ? '行内对比（上下）' : '并排对比（左右）'}
              onClick={() => setLayout(m)}
            >
              {m === 'unified' ? '行内' : '并排'}
            </button>
          ))}
        </div>
        <button
          className="icon-btn tiny"
          title="重新读取 Git 状态"
          aria-label="刷新 Git 状态"
          onClick={() => onRefresh(true)}
        >
          <IconRefresh width={12} height={12} />
        </button>
      </div>

      {!status?.isRepo ? (
        <div className="slot-note">
          <strong>{status ? '当前目录非 Git 仓库' : '正在读取…'}</strong>
          <span>{status?.note || '正在向本机 git 查询…'}</span>
          <span className="slot-row">
            目录：<span className="mono">{cwd}</span>
          </span>
        </div>
      ) : total === 0 ? (
        <div className="empty-note">
          工作区干净：没有未提交的变更。
          <p>
            当 Claude Code（或你）在本目录修改文件后，这里会在约 1 秒内自动刷出变更与红绿对比。
            {loading ? '（正在读取）' : ''}
          </p>
        </div>
      ) : (
        <>
          <div className="gd-groups">
            {staged.length > 0 && (
              <Group
                label="已暂存"
                hint="index 与 HEAD 的差异"
                changes={staged}
                selected={selected}
                onPick={(c) => setSelected({ rel: c.rel, staged: true })}
              />
            )}
            {unstaged.length > 0 && (
              <Group
                label="未暂存 / 未跟踪"
                hint="工作区与 index 的差异"
                changes={unstaged}
                selected={selected}
                onPick={(c) => setSelected({ rel: c.rel, staged: false })}
              />
            )}
            {status.truncated && <div className="gd-note">{status.note}</div>}
          </div>

          {selected && (
            <div className="gd-detail">
              <div className="gd-detail-head">
                <button
                  className="gd-path"
                  title={`${selected.rel}\n点击折叠/展开`}
                  onClick={() => setFolded((f) => !f)}
                >
                  <span className={'gd-caret' + (folded ? '' : ' open')}>▸</span>
                  <span className="mono ellip">{selected.rel}</span>
                </button>
                {/* A diff that belongs to a DIFFERENT file must not be shown as if it
                    were this one's: while the new one is loading, say so. */}
                {diff && !diff.binary && diff.rel === selected.rel ? (
                  <span className="gd-stat mono">
                    <span className="add">+{diff.added}</span>
                    <span className="del">−{diff.removed}</span>
                  </span>
                ) : diffLoading ? (
                  <span className="gd-pending">读取中…</span>
                ) : null}
                <div className="spacer" />
                <button className="icon-btn tiny" title="插入 @路径 到输入框" onClick={() => insertPath(selected.rel)}>
                  <IconAt width={12} height={12} />
                </button>
                <button className="icon-btn tiny" title="在资源管理器定位" onClick={() => reveal(selected.rel)}>
                  <IconFolder width={12} height={12} />
                </button>
                <button className="icon-btn tiny" title="复制相对路径" onClick={() => copyPath(selected.rel)}>
                  <IconCopy width={12} height={12} />
                </button>
              </div>

              {!folded && (
                <div className="gd-scroll">
                  {diffLoading && (!diff || diff.rel !== selected.rel) ? (
                    <div className="gd-note">正在读取差异…</div>
                  ) : diffError ? (
                    <div className="gd-note err">{diffError}</div>
                  ) : diff && diff.rel === selected.rel ? (
                    <>
                      {/* Show the explanation whenever the diff is NOT an ordinary
                          edit: an empty diff, a binary file, a cut diff, or a brand-new
                          file whose lines are all additions by definition. */}
                      {diff.note &&
                        (diff.hunks.length === 0 ||
                          diff.binary ||
                          diff.truncated ||
                          diff.untracked === true) && <div className="gd-note">{diff.note}</div>}
                      <DiffView diff={diff} layout={layout} />
                    </>
                  ) : null}
                </div>
              )}

              <div className="gd-actions">
                <button
                  className="btn ghost"
                  title="把一段审查请求插入底部输入框；由原生 CLI 处理，回车才会送出"
                  onClick={() => {
                    onCompose(REVIEW_PROMPT)
                    onToast('info', '已把审查请求插入输入框（回车才会交给原生 CLI）。')
                  }}
                >
                  让 CC 审查当前变更
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Group({
  label,
  hint,
  changes,
  selected,
  onPick
}: {
  label: string
  hint: string
  changes: GitChange[]
  selected: { rel: string; staged: boolean } | null
  onPick: (c: GitChange) => void
}): React.JSX.Element {
  return (
    <div className="gd-group">
      <div className="gd-group-head">
        <span className="gd-group-label">{label}</span>
        <span className="gd-group-count">{changes.length}</span>
        <span className="gd-group-hint">{hint}</span>
      </div>
      {changes.map((c) => (
        <button
          key={(c.staged ? 's:' : 'w:') + c.rel}
          className={'gd-row' + (selected?.rel === c.rel ? ' on' : '')}
          onClick={() => onPick(c)}
          title={c.origRel ? `${c.origRel} → ${c.rel}` : c.rel}
          data-git-state={c.state}
        >
          <span className={'gd-mark ' + (MARK_CLASS[c.mark] || 'mod')}>{c.mark}</span>
          <span className="gd-row-path">
            {c.origRel && <span className="gd-orig mono">{c.origRel} → </span>}
            <span className="mono ellip">{c.rel}</span>
          </span>
        </button>
      ))}
    </div>
  )
}
