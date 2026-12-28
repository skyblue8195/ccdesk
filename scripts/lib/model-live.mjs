/**
 * Shared helper: run the REAL `readTranscriptModel` from `src/main/transcript.ts`
 * against this machine's actual `~/.claude/projects` transcripts.
 *
 * Why bundle instead of a hand-written re-implementation: the whole point of this
 * acceptance is that the function under test is exactly the one the app ships. We
 * compile the real source with esbuild (stubbing the `electron` import, which the
 * module under test does not actually use) and call it — no copy, no drift.
 */

import { build } from 'esbuild'
import { readdirSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..')

/**
 * Compile `src/main/transcript.ts` to ESM and import it, returning the REAL
 * `readTranscriptModel` and `projectSlug` the application actually uses.
 */
export async function loadRealTranscriptModule() {
  const outDir = mkdtempSync(join(tmpdir(), 'cd-model-live-'))
  const outFile = join(outDir, 'transcript.mjs')
  await build({
    entryPoints: [join(repoRoot, 'src', 'main', 'transcript.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-electron',
        setup(b) {
          b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub-electron' }))
          b.onLoad({ filter: /.*/, namespace: 'stub-electron' }, () => ({
            contents: 'export default { app: { getPath: () => "" } }; export const app = { getPath: () => "" };',
            loader: 'js'
          }))
        }
      }
    ]
  })
  const mod = await import(pathToFileURL(outFile).href)
  return { mod, cleanup: () => rmSync(outDir, { recursive: true, force: true }) }
}

/** Every real transcript file on this machine, newest first. */
export function realTranscripts(limit = 40) {
  const root = join(homedir(), '.claude', 'projects')
  if (!existsSync(root)) return []
  const out = []
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const dpath = join(root, dir.name)
    let files = []
    try {
      files = readdirSync(dpath).filter((f) => f.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const f of files) {
      const p = join(dpath, f)
      try {
        out.push({
          slug: dir.name,
          file: p,
          claudeSessionId: f.replace(/\.jsonl$/, ''),
          size: statSync(p).size,
          mtime: statSync(p).mtimeMs
        })
      } catch {
        /* ignore */
      }
    }
  }
  out.sort((a, b) => b.mtime - a.mtime)
  return out.slice(0, limit)
}
