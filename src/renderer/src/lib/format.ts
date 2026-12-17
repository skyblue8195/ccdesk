/** Small display helpers. No business logic, no I/O. */

export function relativeTime(iso: string): string {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ''
  const d = Date.now() - t
  if (d < 0) return '刚刚'
  const s = Math.floor(d / 1000)
  if (s < 45) return '刚刚'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const day = Math.floor(h / 24)
  if (day < 30) return `${day} 天前`
  const mo = Math.floor(day / 30)
  if (mo < 12) return `${mo} 个月前`
  return `${Math.floor(mo / 12)} 年前`
}

/** Compact a long Windows path for the rail: keep the tail, drop the middle. */
export function shortPath(p: string, max = 44): string {
  if (!p || p.length <= max) return p
  const base = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  if (base && base.length + 6 >= max) return '…' + base.slice(-(max - 1))
  const head = parts[0]
  return `${head}\\…\\${base}`
}

export function basename(p: string): string {
  const b = (p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  return b || p || '(未知)'
}

export function prettyDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Show a concrete model id nicely: keep the real id, just trim a vendor prefix. */
export function displayModelName(id: string): string {
  return id.replace(/^anthropic[./]/, '').trim()
}
