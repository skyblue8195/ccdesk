/**
 * Safe Markdown renderer (PLAN_02 §2.2).
 *
 * It turns the parser's AST into React elements. There is NO `dangerouslySetInnerHTML`
 * in this file — and none anywhere in the app — so model output, file contents and
 * tool results are text nodes by construction: HTML in a transcript is displayed as
 * HTML source, not executed.
 */

import { useMemo, useState } from 'react'
import { api } from '../../api'
import { langLabel, tokenize } from '../../lib/highlight'
import { parseMarkdown, type MdBlock, type MdInline } from '../../lib/markdown'

/** Above this size the body is shown as preformatted text (parsing would be waste). */
const PLAIN_ABOVE = 80_000
/** Code blocks longer than this start collapsed. */
const CODE_COLLAPSE_LINES = 24

function Inline({ nodes }: { nodes: MdInline[] }): React.JSX.Element {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case 'text':
            return <span key={i}>{n.v}</span>
          case 'code':
            return (
              <code key={i} className="md-code">
                {n.v}
              </code>
            )
          case 'strong':
            return (
              <strong key={i}>
                <Inline nodes={n.v} />
              </strong>
            )
          case 'em':
            return (
              <em key={i}>
                <Inline nodes={n.v} />
              </em>
            )
          case 'del':
            return (
              <del key={i}>
                <Inline nodes={n.v} />
              </del>
            )
          case 'link':
            return (
              <a
                key={i}
                className="md-link"
                href={n.href}
                title={n.href + '\n点击用系统浏览器打开'}
                onClick={(e) => {
                  // Never navigate the app window: open in the OS browser instead.
                  e.preventDefault()
                  void api.openExternal(n.href)
                }}
              >
                <Inline nodes={n.v} />
              </a>
            )
          default:
            return null
        }
      })}
    </>
  )
}

function CodeBlock({ lang, code }: { lang: string; code: string }): React.JSX.Element {
  const lines = useMemo(() => code.split('\n').length, [code])
  const collapsible = lines > CODE_COLLAPSE_LINES
  const [open, setOpen] = useState(!collapsible)
  const [copied, setCopied] = useState(false)
  const tokens = useMemo(
    () => (open ? tokenize(code, lang) : tokenize(code.split('\n').slice(0, 12).join('\n'), lang)),
    [code, lang, open]
  )

  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      },
      () => undefined
    )
  }

  return (
    <div className="md-codeblock">
      <div className="md-codeblock-head">
        <span className="md-lang">{langLabel(lang)}</span>
        <span className="md-lines">{lines} 行</span>
        <div className="spacer" />
        {collapsible && (
          <button className="md-btn" onClick={() => setOpen((v) => !v)}>
            {open ? '收起' : `展开全部（${lines} 行）`}
          </button>
        )}
        <button className="md-btn" onClick={copy}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="md-pre">
        <code>
          {tokens.map((t, i) => (
            <span key={i} className={t.type === 'plain' ? undefined : 'tok-' + t.type}>
              {t.v}
            </span>
          ))}
          {collapsible && !open ? '\n…' : ''}
        </code>
      </pre>
    </div>
  )
}

function Table({ block }: { block: Extract<MdBlock, { t: 'table' }> }): React.JSX.Element {
  /** Parser alignment tokens → CSS values. */
  const css = (a: 'l' | 'c' | 'r' | null): 'left' | 'center' | 'right' | undefined =>
    a === 'l' ? 'left' : a === 'c' ? 'center' : a === 'r' ? 'right' : undefined
  return (
    <div className="md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>
            {block.head.map((c, i) => (
              <th key={i} style={block.align[i] ? { textAlign: css(block.align[i]) } : undefined}>
                <Inline nodes={c} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => (
                <td key={ci} style={block.align[ci] ? { textAlign: css(block.align[ci]) } : undefined}>
                  <Inline nodes={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Render one Markdown body.
 *
 * `compact` is used for folded reasoning blocks and tool output, where headings and
 * rules would only add noise.
 */
export default function Markdown({
  text,
  compact = false
}: {
  text: string
  compact?: boolean
}): React.JSX.Element {
  const blocks = useMemo(
    () => (text.length > PLAIN_ABOVE ? null : parseMarkdown(text)),
    [text]
  )

  if (!blocks) {
    return <div className="md-plain">{text}</div>
  }

  return (
    <div className={'md' + (compact ? ' compact' : '')}>
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'p':
            return (
              <p key={i} className="md-p">
                <Inline nodes={b.v} />
              </p>
            )
          case 'h': {
            const Tag = (`h${Math.min(6, b.level + 1)}`) as 'h2'
            return (
              <Tag key={i} className={'md-h md-h' + b.level}>
                <Inline nodes={b.v} />
              </Tag>
            )
          }
          case 'code':
            return <CodeBlock key={i} lang={b.lang} code={b.v} />
          case 'quote':
            return (
              <blockquote key={i} className="md-quote">
                <Inline nodes={b.v} />
              </blockquote>
            )
          case 'hr':
            return <hr key={i} className="md-hr" />
          case 'table':
            return <Table key={i} block={b} />
          case 'list':
            return b.ordered ? (
              <ol key={i} className="md-list" start={b.start}>
                {b.items.map((it, j) => (
                  <li key={j} className={it.checked === undefined ? undefined : 'md-task'}>
                    {it.checked !== undefined && (
                      <span className={'md-check' + (it.checked ? ' on' : '')}>
                        {it.checked ? '✓' : ''}
                      </span>
                    )}
                    <Inline nodes={it.v} />
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={i} className="md-list">
                {b.items.map((it, j) => (
                  <li key={j} className={it.checked === undefined ? undefined : 'md-task'}>
                    {it.checked !== undefined && (
                      <span className={'md-check' + (it.checked ? ' on' : '')}>
                        {it.checked ? '✓' : ''}
                      </span>
                    )}
                    <Inline nodes={it.v} />
                  </li>
                ))}
              </ul>
            )
          default:
            return null
        }
      })}
    </div>
  )
}
