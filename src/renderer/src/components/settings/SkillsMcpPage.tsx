/**
 * Skills & MCP 只读总览 (PLAN_03 §2.3).
 *
 * Read-only by construction: this page renders what `main/extensions-scan.ts` found on
 * disk and offers exactly one action per row — reveal the file in Explorer. It never
 * enables, disables or edits anything, and it never reads a credential: the scan is
 * written so that `env` blocks and MCP `args` (both of which routinely hold keys) are
 * skipped entirely rather than filtered afterwards.
 *
 * Scope is shown on every row, because "installed" and "live in this session" are not
 * the same claim: a plugin-marketplace skill exists on disk, while whether the CLI has
 * that plugin enabled is the CLI's own bookkeeping — which this page says out loud.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ExtensionsOverview, McpServerEntry, SkillEntry, SkillScope } from '@shared/types'
import { api } from '../../api'
import { IconExternal, IconPlugSmall, IconRefresh, IconSkill } from '../icons'

interface Props {
  sessionId: string | null
  cwd: string | null
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
}

const SCOPE_LABEL: Record<SkillScope, string> = {
  user: '用户级',
  project: '项目级',
  plugin: '插件市场'
}

export default function SkillsMcpPage({ sessionId, cwd, onToast }: Props): React.JSX.Element {
  const [data, setData] = useState<ExtensionsOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    const r = await api.extensions(sessionId || undefined)
    setLoading(false)
    if (r.ok) {
      setData(r.data)
      setError(null)
    } else {
      setError(r.error)
    }
  }, [sessionId])

  useEffect(() => {
    void load()
  }, [load])

  const reveal = useCallback(
    (path: string): void => {
      void api.openPath(path)
    },
    []
  )

  const byScope = (scope: SkillScope): SkillEntry[] =>
    (data?.skills || []).filter((s) => s.scope === scope)

  return (
    <div className="set-page">
      <div className="set-page-head">
        <div>
          <h3>Skills &amp; MCP（只读总览）</h3>
          <p className="set-page-sub">
            ClaudeDesk 只扫描并展示，<strong>不会启用、停用或修改</strong>你的任何全局配置，
            也不读取配置里的环境变量与密钥。
          </p>
        </div>
        <button className="btn ghost" disabled={loading} onClick={() => void load()}>
          <IconRefresh width={12} height={12} /> {loading ? '扫描中…' : '重新扫描'}
        </button>
      </div>

      {!cwd && (
        <div className="callout warn">
          未选择会话：只扫描了机器级位置。项目级 <span className="mono">.claude/skills</span> 与
          <span className="mono"> .mcp.json</span> 需要先打开一个会话。
        </div>
      )}

      {error && <div className="gd-note err">{error}</div>}

      <div className="section-label">
        Skills {data ? `（${data.skills.length}）` : ''}
        {data?.skillsTruncated && <span className="tag warn">已截断</span>}
      </div>
      {data && data.skills.length === 0 ? (
        <div className="empty-note">
          未发现已安装的 Skill。
          <p>
            已扫描：<span className="mono">~/.claude/skills</span>、
            <span className="mono">{cwd ? '.claude/skills、.agents/skills' : '（项目级：未选择会话）'}</span>、
            以及插件市场目录。这里是空的，说明本机确实没有安装 —— 不是读取失败。
          </p>
        </div>
      ) : (
        (['user', 'project', 'plugin'] as const).map((scope) => {
          const rows = byScope(scope)
          if (rows.length === 0) return null
          return (
            <div key={scope}>
              <div className="ext-scope">{SCOPE_LABEL[scope]}</div>
              {rows.map((s) => (
                <div className="ext-row" key={s.scope + ':' + s.path}>
                  <span className="ext-icon">
                    <IconSkill width={13} height={13} />
                  </span>
                  <div className="ext-body">
                    <div className="ext-name">
                      {s.name}
                      {s.argumentHint && <span className="ext-args mono">{s.argumentHint}</span>}
                    </div>
                    <div className="ext-desc">{s.description || '（该 SKILL.md 未声明 description）'}</div>
                    <div className="ext-src mono" title={s.path}>
                      {s.source}
                    </div>
                  </div>
                  <button className="icon-btn tiny" title="在资源管理器定位 SKILL.md" onClick={() => reveal(s.path)}>
                    <IconExternal width={12} height={12} />
                  </button>
                </div>
              ))}
            </div>
          )
        })
      )}

      <div className="section-label">
        MCP 服务器 {data ? `（${data.mcp.length}）` : ''}
      </div>
      {data && data.mcp.length === 0 ? (
        <div className="empty-note">
          未发现已配置的 MCP 服务器。
          <p>
            已扫描：<span className="mono">~/.claude.json</span>（用户级与项目级）与项目
            <span className="mono"> .mcp.json</span>。没有条目即表示本机没有配置。
          </p>
        </div>
      ) : (
        (data?.mcp || []).map((m: McpServerEntry) => (
          <div className="ext-row" key={m.source + ':' + m.name}>
            <span className="ext-icon">
              <IconPlugSmall width={13} height={13} />
            </span>
            <div className="ext-body">
              <div className="ext-name">
                {m.name}
                <span className="tag">{m.scope === 'user' ? '用户级' : '项目级'}</span>
                <span className={'tag ' + (m.enabled === false ? 'warn' : m.enabled ? 'ok' : '')}>
                  {m.enabled === null ? '未记录开关' : m.enabled ? '已启用' : '已停用'}
                </span>
              </div>
              <div className="ext-desc">
                传输 <span className="mono">{m.transport}</span> · 目标{' '}
                <span className="mono">{m.target}</span>
                <span className="muted">（只显示命令名或域名；参数与环境变量可能含密钥，一律不展示）</span>
              </div>
              <div className="ext-src mono">{m.source}</div>
            </div>
          </div>
        ))
      )}

      {data && data.notes.length > 0 && (
        <div className="note" style={{ marginTop: 14 }}>
          {data.notes.map((n, i) => (
            <div key={i}>· {n}</div>
          ))}
        </div>
      )}
    </div>
  )
}
