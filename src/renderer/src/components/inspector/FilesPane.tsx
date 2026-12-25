/**
 * 文件 (Explorer) pane — PLAN_03 §2.2.2.
 *
 * A lazily-expanded tree of the ACTIVE session's working directory plus a read-only
 * preview of the selected file.
 *
 * Deliberate properties:
 *   - Nothing is walked until the user opens it. A directory node is only listed when
 *     it is expanded, and directories that are noise by convention (`.git`,
 *     `node_modules`, `dist`, …) start collapsed — they are still listed and can be
 *     opened on purpose, they are just never opened for you.
 *   - The filter box uses the SAME bounded workspace index the `@` completion uses, so
 *     typing here cannot trigger an unbounded scan of a huge repository.
 *   - The preview never renders a file it could not read: binary, oversized and
 *     unreadable files each say so.
 *   - The renderer only ever sends a path RELATIVE to the session cwd; main resolves
 *     and re-validates it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FilePreview, FileMatch, WorkspaceEntry, WorkspaceListing } from '@shared/types'
import { api } from '../../api'
import { langFromPath, tokenize, type CodeToken } from '../../lib/highlight'
import { fmtBytes } from '../../state/workspace'
import {
  IconAt,
  IconCaret,
  IconCopy,
  IconExternal,
  IconFile,
  IconFolder,
  IconRefresh,
  IconSearch
} from '../icons'

interface Props {
  sessionId: string
  cwd: string
  /** Bumped by App whenever the workspace watcher pings, to refresh the tree. */
  tick: number
  /** Push `@path ` into the composer (which writes to the same PTY). */
  onCompose: (text: string) => void
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
}

/** Lines of preview we are willing to render (a 512KB file is ~10k lines). */
const PREVIEW_LINE_MAX = 2500
const PREVIEW_CHAR_MAX = 200_000

export default function FilesPane({
  sessionId,
  cwd,
  tick,
  onCompose,
  onToast
}: Props): React.JSX.Element {
  /** Directory listings, keyed by cwd-relative path ('' = the root). */
  const [listings, setListings] = useState<Map<string, WorkspaceListing>>(new Map())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']))
  const [rootError, setRootError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState<FilePreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const [filter, setFilter] = useState('')
  const [matches, setMatches] = useState<FileMatch[] | null>(null)
  const [matchNote, setMatchNote] = useState('')
  const [searching, setSearching] = useState(false)
  const searchTimer = useRef<number | null>(null)

  /** Read one directory and remember it. Returns the listing (or null on failure). */
  const load = useCallback(
    async (rel: string): Promise<WorkspaceListing | null> => {
      const r = await api.listDir(sessionId, rel)
      if (!r.ok) {
        if (rel === '') setRootError(r.error)
        return null
      }
      if (rel === '') setRootError(null)
      setListings((prev) => {
        const next = new Map(prev)
        next.set(rel, r.data)
        return next
      })
      return r.data
    },
    [sessionId]
  )

  // A new session resets the whole tree: the old paths belong to another directory.
  useEffect(() => {
    setListings(new Map())
    setExpanded(new Set(['']))
    setSelected(null)
    setPreview(null)
    setFilter('')
    setMatches(null)
    void load('')
  }, [sessionId, load])

  // A change ping (or an explicit refresh) re-reads the root and every open directory,
  // so both the entries and their git markers follow the CLI's edits. The set of open
  // directories is read from a ref: expanding a node already loads it, so making that a
  // dependency would only cause a second, pointless round of requests.
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const seenTick = useRef(tick)
  useEffect(() => {
    if (seenTick.current === tick) return
    seenTick.current = tick
    const dirs = ['', ...[...expandedRef.current].filter((d) => d !== '')]
    void Promise.all(dirs.map((d) => load(d)))
  }, [tick, load])

  const toggleDir = useCallback(
    (entry: WorkspaceEntry): void => {
      setExpanded((prev) => {
        const next = new Set(prev)
        if (next.has(entry.rel)) next.delete(entry.rel)
        else next.add(entry.rel)
        return next
      })
      if (!listings.has(entry.rel)) void load(entry.rel)
    },
    [listings, load]
  )

  const pickFile = useCallback((rel: string): void => {
    setSelected(rel)
  }, [])

  // ---- preview --------------------------------------------------------------
  useEffect(() => {
    if (!selected) {
      setPreview(null)
      setPreviewError(null)
      return
    }
    let alive = true
    setPreviewLoading(true)
    void (async () => {
      const r = await api.previewFile(sessionId, selected)
      if (!alive) return
      if (r.ok) {
        setPreview(r.data)
        setPreviewError(null)
      } else {
        setPreview(null)
        setPreviewError(r.error)
      }
      setPreviewLoading(false)
    })()
    return () => {
      alive = false
    }
  }, [sessionId, selected, tick])

  // ---- filter (bounded workspace index) ------------------------------------
  useEffect(() => {
    const q = filter.trim()
    if (searchTimer.current !== null) {
      window.clearTimeout(searchTimer.current)
      searchTimer.current = null
    }
    if (q.length === 0) {
      setMatches(null)
      setMatchNote('')
      return
    }
    setSearching(true)
    searchTimer.current = window.setTimeout(async () => {
      searchTimer.current = null
      const r = await api.searchFiles(sessionId, q)
      setSearching(false)
      if (!r.ok) {
        setMatches([])
        setMatchNote(r.error)
        return
      }
      setMatches(r.data.matches)
      setMatchNote(
        r.data.complete
          ? `在 ${r.data.indexed} 个条目的工作区索引中匹配`
          : `索引已达上限（${r.data.indexed} 项），可能未列出全部文件`
      )
    }, 160)
    return () => {
      if (searchTimer.current !== null) {
        window.clearTimeout(searchTimer.current)
        searchTimer.current = null
      }
    }
  }, [filter, sessionId])

  const root = listings.get('')
  const selectedEntry = useMemo(() => {
    if (!selected) return null
    for (const l of listings.values()) {
      const hit = l.entries.find((e) => e.rel === selected && !e.isDir)
      if (hit) return hit
    }
    return null
  }, [listings, selected])

  const insertPath = useCallback(
    (rel: string): void => {
      onCompose(`@${rel} `)
      onToast('info', '已把该文件作为 @ 引用插入底部输入框（回车才会送出）。')
    },
    [onCompose, onToast]
  )

  return (
    <div className="insp-pane">
      <div className="insp-bar">
        <div className="sidebar-search insp-search">
          <span className="search-icon">
            <IconSearch width={12} height={12} />
          </span>
          <input
            className="input"
            value={filter}
            placeholder="过滤文件名或路径…"
            aria-label="过滤工作区文件"
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <button
          className="icon-btn tiny"
          title="重新读取目录与 Git 标记"
          aria-label="刷新文件树"
          onClick={() => {
            setListings(new Map())
            const dirs = ['', ...[...expanded].filter((d) => d !== '')]
            void Promise.all(dirs.map((d) => load(d)))
          }}
        >
          <IconRefresh width={12} height={12} />
        </button>
      </div>

      <div className="ft-scroll">
        {rootError ? (
          <div className="slot-note">
            <strong>无法读取工作目录</strong>
            <span>{rootError}</span>
          </div>
        ) : matches !== null ? (
          /* Filter mode: a flat, ranked list from the bounded workspace index. */
          <>
            <div className="ft-note">
              {searching ? '搜索中…' : matchNote}
            </div>
            {matches.length === 0 && !searching && <div className="empty-note">没有匹配的文件。</div>}
            {matches.map((m) => (
              <button
                key={(m.isDir ? 'd:' : 'f:') + m.rel}
                className={'ft-flat-row' + (selected === m.rel ? ' on' : '')}
                disabled={m.isDir}
                title={m.isDir ? `${m.rel}（目录，请在树中展开）` : m.rel}
                onClick={() => !m.isDir && pickFile(m.rel)}
              >
                {m.isDir ? <IconFolder width={12} height={12} /> : <IconFile width={12} height={12} />}
                <span className="ft-name">{m.name}</span>
                {m.dir && <span className="ft-dir mono">{m.dir}</span>}
              </button>
            ))}
          </>
        ) : (
          <TreeLevel
            rel=""
            depth={0}
            listings={listings}
            expanded={expanded}
            selected={selected}
            onToggle={toggleDir}
            onPick={pickFile}
            onInsert={insertPath}
          />
        )}
      </div>

      {selected && (
        <div className="ft-preview">
          <div className="ft-preview-head">
            <span className="mono ellip" title={selected}>
              {selected}
            </span>
            <div className="spacer" />
            <button className="icon-btn tiny" title="插入 @路径 到输入框" onClick={() => insertPath(selected)}>
              <IconAt width={12} height={12} />
            </button>
            <button
              className="icon-btn tiny"
              title="复制相对路径"
              onClick={() => {
                void navigator.clipboard.writeText(selected).then(
                  () => onToast('ok', `已复制相对路径：${selected}`),
                  () => onToast('err', '复制失败（剪贴板不可用）')
                )
              }}
            >
              <IconCopy width={12} height={12} />
            </button>
            <button
              className="icon-btn tiny"
              title="用系统默认程序打开"
              onClick={() =>
                void api.openInDefaultApp(sessionId, selected).then((r) => {
                  if (!r.ok) onToast('err', r.error)
                })
              }
            >
              <IconExternal width={12} height={12} />
            </button>
            <button
              className="icon-btn tiny"
              title="在资源管理器定位"
              onClick={() => void api.revealInFolder(sessionId, selected)}
            >
              <IconFolder width={12} height={12} />
            </button>
            <button
              className="icon-btn tiny"
              title="关闭预览"
              aria-label="关闭预览"
              onClick={() => setSelected(null)}
            >
              ×
            </button>
          </div>
          <div className="ft-preview-meta">
            {preview ? (
              <>
                <span>{fmtBytes(preview.size)}</span>
                <span>{preview.lines} 行</span>
                {preview.truncated && <span className="tag warn">已截断</span>}
                {preview.binary && <span className="tag warn">二进制</span>}
                {selectedEntry?.git && <span className={'gd-mark ' + markClass(selectedEntry.git)}>{selectedEntry.git}</span>}
              </>
            ) : (
              <span>{previewLoading ? '读取中…' : ''}</span>
            )}
          </div>
          <div className="ft-preview-body">
            {previewError ? (
              <div className="gd-note err">{previewError}</div>
            ) : preview && preview.binary ? (
              <div className="gd-note">{preview.note}</div>
            ) : preview && preview.text.length === 0 ? (
              <div className="gd-note">{preview.note || '（空文件）'}</div>
            ) : preview ? (
              <CodePreview path={selected} text={preview.text} note={preview.note} />
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

function markClass(mark: string): string {
  if (mark === '??' || mark === 'A') return 'new'
  if (mark === 'D') return 'del'
  if (mark === 'U') return 'conflict'
  return 'mod'
}

/** One level of the tree; recurses into expanded children. */
function TreeLevel({
  rel,
  depth,
  listings,
  expanded,
  selected,
  onToggle,
  onPick,
  onInsert
}: {
  rel: string
  depth: number
  listings: Map<string, WorkspaceListing>
  expanded: Set<string>
  selected: string | null
  onToggle: (e: WorkspaceEntry) => void
  onPick: (rel: string) => void
  onInsert: (rel: string) => void
}): React.JSX.Element {
  const listing = listings.get(rel)
  if (!listing) {
    return <div className="ft-note" style={{ paddingLeft: 8 + depth * 12 }}>读取中…</div>
  }
  if (listing.entries.length === 0) {
    return (
      <div className="ft-note" style={{ paddingLeft: 8 + depth * 12 }}>
        {listing.note || '（空目录）'}
      </div>
    )
  }
  const maxName = Math.max(40, 120 - depth * 12)
  return (
    <>
      {listing.entries.map((entry) => {
        const isOpen = expanded.has(entry.rel)
        return (
          <div key={(entry.isDir ? 'd:' : 'f:') + entry.rel}>
            <div
              className={'ft-row' + (selected === entry.rel ? ' on' : '') + (entry.isDir ? ' dir' : '')}
              style={{ paddingLeft: 6 + depth * 12 }}
            >
              {entry.isDir ? (
                <button
                  className="ft-toggle"
                  title={entry.collapsedByDefault ? '默认折叠（按需展开）' : '展开/折叠'}
                  aria-expanded={isOpen}
                  onClick={() => onToggle(entry)}
                >
                  <span className={'ft-caret' + (isOpen ? ' open' : '')}>
                    <IconCaret width={11} height={11} />
                  </span>
                </button>
              ) : (
                <span className="ft-toggle" />
              )}
              <button
                className="ft-main"
                title={entry.rel + (entry.unreadable ? '\n（该路径指向工作目录之外，不会展开）' : '')}
                onClick={() => (entry.isDir ? onToggle(entry) : onPick(entry.rel))}
              >
                <span className={'ft-icon' + (entry.isDir ? ' dir' : '')}>
                  {entry.isDir ? <IconFolder width={12} height={12} /> : <IconFile width={12} height={12} />}
                </span>
                <span className="ft-name" style={{ maxWidth: maxName }} title={entry.name}>
                  {entry.name}
                </span>
                {entry.symlink && (
                  <span className="ft-link" title={entry.unreadable ? '符号链接/联接：目标在工作目录之外，不予展开' : '符号链接/联接'}>
                    →
                  </span>
                )}
                {entry.unreadable && <span className="ft-warn" title="不可展开">!</span>}
                {!entry.isDir && entry.size !== undefined && entry.size > 0 && (
                  <span className="ft-size">{fmtBytes(entry.size)}</span>
                )}
                {entry.git && <span className={'gd-mark ' + markClass(entry.git)}>{entry.git}</span>}
              </button>
              {!entry.isDir && (
                <button
                  className="ft-act"
                  title="插入 @路径 到输入框"
                  onClick={(e) => {
                    e.stopPropagation()
                    onInsert(entry.rel)
                  }}
                >
                  <IconAt width={11} height={11} />
                </button>
              )}
            </div>
            {entry.isDir && isOpen && (
              <TreeLevel
                rel={entry.rel}
                depth={depth + 1}
                listings={listings}
                expanded={expanded}
                selected={selected}
                onToggle={onToggle}
                onPick={onPick}
                onInsert={onInsert}
              />
            )}
          </div>
        )
      })}
      {listing.truncated && <div className="ft-note">{listing.note}</div>}
    </>
  )
}

/**
 * Read-only code preview.
 *
 * Tokens are split at newlines so each line can carry its own gutter number — the
 * tokenizer works on the whole body, and slicing its output per line keeps the
 * highlighting exactly consistent with the chat's code blocks.
 */
function CodePreview({
  path,
  text,
  note
}: {
  path: string
  text: string
  note: string
}): React.JSX.Element {
  const { lines, cut } = useMemo(() => {
    const clipped = text.length > PREVIEW_CHAR_MAX ? text.slice(0, PREVIEW_CHAR_MAX) : text
    const all = splitTokenLines(clipped, langFromPath(path))
    const over = all.length > PREVIEW_LINE_MAX || clipped.length < text.length
    return { lines: all.slice(0, PREVIEW_LINE_MAX), cut: over }
  }, [path, text])

  return (
    <div className="ft-code">
      <pre className="ft-code-pre">
        <code>
          {lines.map((tokens, i) => (
            <span className="ft-code-line" key={i}>
              <span className="ft-code-no">{i + 1}</span>
              {tokens.map((t, j) => (
                <span key={j} className={t.type === 'plain' ? undefined : 'tok-' + t.type}>
                  {t.v}
                </span>
              ))}
              {'\n'}
            </span>
          ))}
        </code>
      </pre>
      {(cut || note) && (
        <div className="gd-note">
          {cut ? `仅预览前 ${lines.length} 行（用系统默认程序打开可看全文）` : note}
        </div>
      )}
    </div>
  )
}

/** Tokenize, then split the token stream into per-line runs. */
function splitTokenLines(code: string, lang: string): CodeToken[][] {
  const tokens = tokenize(code, lang)
  const lines: CodeToken[][] = [[]]
  for (const t of tokens) {
    const parts = t.v.split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([])
      if (parts[i].length > 0) lines[lines.length - 1].push({ type: t.type, v: parts[i] })
    }
  }
  return lines
}
