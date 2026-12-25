/**
 * Red/green diff renderer for the inspector (PLAN_03 §2.2.1).
 *
 * Two layouts over the SAME parsed hunks:
 *   - `unified` — one column, old/new line numbers side by side, `+`/`−` signs;
 *   - `split`   — old on the left, new on the right, with removals aligned against the
 *                 additions they replaced (that pairing is the whole point of a split
 *                 view; simply stacking both columns would be a lie about what changed).
 *
 * Everything rendered here came from `git diff` on the main side. A hunk that was cut
 * for size says so; nothing is silently dropped.
 */

import { useMemo } from 'react'
import type { GitDiff, GitDiffHunk, GitDiffLine } from '@shared/types'

export type DiffLayout = 'unified' | 'split'

interface Props {
  diff: GitDiff
  layout: DiffLayout
}

export default function DiffView({ diff, layout }: Props): React.JSX.Element {
  if (diff.binary) {
    return (
      <div className="gd-note">
        <span className="tag warn">二进制</span>
        {diff.note}
      </div>
    )
  }
  if (diff.hunks.length === 0) {
    return <div className="gd-note">{diff.note}</div>
  }

  return (
    <div className={'gd' + (layout === 'split' ? ' split' : '')}>
      {diff.hunks.map((h, i) => (
        <div className="gd-hunk" key={h.header + ':' + i}>
          <div className="gd-hunk-head">{h.header}</div>
          {layout === 'unified' ? <UnifiedHunk hunk={h} /> : <SplitHunk hunk={h} />}
        </div>
      ))}
      {diff.truncated && (
        <div className="gd-note">
          差异内容较大，已截断显示（上方 +{diff.added} / −{diff.removed} 统计覆盖整个文件）
        </div>
      )}
    </div>
  )
}

function lineSign(kind: GitDiffLine['kind']): string {
  return kind === 'add' ? '+' : kind === 'del' ? '−' : kind === 'meta' ? '' : ' '
}

function UnifiedHunk({ hunk }: { hunk: GitDiffHunk }): React.JSX.Element {
  return (
    <div className="gd-body">
      {hunk.lines.map((l, i) => (
        <div className={'gd-line ' + l.kind} key={i}>
          <span className="gd-no">{l.oldNo ?? ''}</span>
          <span className="gd-no">{l.newNo ?? ''}</span>
          <span className="gd-sign">{lineSign(l.kind)}</span>
          <span className="gd-text">{l.text || '\u00a0'}</span>
        </div>
      ))}
    </div>
  )
}

/** One side-by-side row: a left (old) cell and a right (new) cell. */
interface SplitRow {
  left: GitDiffLine | null
  right: GitDiffLine | null
}

/**
 * Pair removals with the additions that replaced them.
 *
 * A hunk is a sequence of runs: a run of `-` lines, then a run of `+` lines, then
 * context. Pairing them index-by-index is what makes a split view readable — an
 * unpaired removal sits alone on the left, and its replacement sits opposite it.
 */
function splitRows(hunk: GitDiffHunk): SplitRow[] {
  const rows: SplitRow[] = []
  const lines = hunk.lines
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.kind === 'ctx') {
      rows.push({ left: line, right: line })
      i++
      continue
    }
    if (line.kind === 'meta') {
      rows.push({ left: line, right: null })
      i++
      continue
    }
    const before = i
    const dels: GitDiffLine[] = []
    const adds: GitDiffLine[] = []
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++])
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++])
    if (i === before) {
      // Defensive: never spin on an unexpected kind.
      i++
      continue
    }
    const n = Math.max(dels.length, adds.length)
    for (let k = 0; k < n; k++) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null })
    }
  }
  return rows
}

function SplitHunk({ hunk }: { hunk: GitDiffHunk }): React.JSX.Element {
  const rows = useMemo(() => splitRows(hunk), [hunk])
  return (
    <div className="gd-body">
      {rows.map((r, i) => (
        <div className="gd-split-row" key={i}>
          <div className={'gd-cell ' + (r.left ? r.left.kind : 'empty')}>
            <span className="gd-no">{r.left?.oldNo ?? ''}</span>
            <span className="gd-sign">{r.left ? lineSign(r.left.kind) : ''}</span>
            <span className="gd-text">{r.left ? r.left.text || '\u00a0' : ''}</span>
          </div>
          <div className={'gd-cell ' + (r.right ? r.right.kind : 'empty')}>
            <span className="gd-no">{r.right?.newNo ?? ''}</span>
            <span className="gd-sign">{r.right ? lineSign(r.right.kind) : ''}</span>
            <span className="gd-text">{r.right ? r.right.text || '\u00a0' : ''}</span>
          </div>
        </div>
      ))}
    </div>
  )
}
