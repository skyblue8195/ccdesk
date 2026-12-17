/**
 * Verify 对话模式's data source: read real transcripts off disk and print only
 * structural facts (turn counts, roles, models, tool NAMES). Message bodies are
 * deliberately withheld — the probe must not echo user content.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROOT = 'E:/Desktop/ClaudeDesk'
const { readTranscript, transcriptPath, projectSlug } =
  await import('file:///' + ROOT + '/.smoke/transcript-probe.bundle.mjs')

const projectsRoot = join(homedir(), '.claude', 'projects')
console.log('projects root :', projectsRoot, 'exists=', existsSync(projectsRoot))

// Find the biggest real transcript available on this machine.
const found = []
for (const dir of readdirSync(projectsRoot, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue
  const full = join(projectsRoot, dir.name)
  for (const f of readdirSync(full)) {
    if (!f.endsWith('.jsonl')) continue
    const p = join(full, f)
    found.push({ slug: dir.name, id: f.replace('.jsonl', ''), size: statSync(p).size })
  }
}
found.sort((a, b) => b.size - a.size)
console.log('candidate transcripts :', found.length)
console.log('largest 5 (bytes)     :', found.slice(0, 5).map((f) => f.size).join(', '))

// Map a slug back to a cwd the way the app does, then read it through the shipped
// reader. Slugs encode the cwd; reconstruct a plausible one for the top entries.
console.log('\n--- slug round-trip ---------------------------------------------')
for (const f of found.slice(0, 3)) {
  // The reader only needs a cwd whose slug matches; rebuild from the slug itself.
  const resumedCwd = f.slug.replace(/-/g, '/').replace(/^C\//, 'C:/')
  const p1 = transcriptPath(resumedCwd, f.id)
  console.log(`slug=${f.slug}`)
  console.log(`  resolved via projectSlug(${projectSlug(resumedCwd)}) -> ${p1 ? 'FOUND' : 'null'}`)
  if (!p1) continue
  const res = await readTranscript(resumedCwd, f.id)
  const roles = res.messages.reduce((a, m) => ((a[m.role] = (a[m.role] || 0) + 1), a), {})
  const models = res.messages.filter((m) => m.model).map((m) => m.model)
  const toolNames = res.messages.flatMap((m) => m.tools || [])
  console.log(`  turns=${res.messages.length} roles=${JSON.stringify(roles)}`)
  console.log(`  models seen=${JSON.stringify(Array.from(new Set(models)))}`)
  console.log(`  tool names=${JSON.stringify(Array.from(new Set(toolNames)).slice(0, 12))}`)
  console.log(`  available=${res.messages.length > 0}`)
}

console.log('\n=== SUMMARY =====================================================')
const okReads = []
for (const f of found.slice(0, 6)) {
  const cwd = f.slug.replace(/-/g, '/').replace(/^C\//, 'C:/')
  const res = await readTranscript(cwd, f.id)
  okReads.push({ id: f.id.slice(0, 8), turns: res.messages.length })
}
console.log('  readable transcripts :', okReads.filter((r) => r.turns > 0).length, '/', okReads.length)
for (const r of okReads) console.log(`    ${r.id}… -> ${r.turns} turns`)
