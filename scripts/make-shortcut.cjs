/**
 * Create (or refresh) the current user's desktop shortcut for ClaudeDesk.
 *
 * Uses Electron's official `shell.writeShortcutLink` / `shell.readShortcutLink`
 * instead of WScript.Shell COM, then reads the link back so the result is verified
 * rather than assumed. No window is ever shown.
 *
 * Usage:
 *   npx electron scripts/make-shortcut.cjs <exePath> [--name ClaudeDesk]
 *
 * Exits 0 only when the shortcut exists AND resolves to the expected target.
 * If a same-name shortcut already points at something else, a timestamped name is
 * used instead (per the task book: never clobber an unrelated shortcut).
 */
const { app, shell } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const exePath = path.resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const baseName = arg('--name', 'ClaudeDesk')

/**
 * The desktop the SHELL actually shows. `%USERPROFILE%\Desktop` frequently does not
 * exist or is not the real desktop on relocated profiles, so the registry value
 * (the same source Explorer uses) wins whenever it can be read.
 */
function desktopDir() {
  const override = arg('--desktop', null)
  if (override) return path.resolve(override)

  for (const key of [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders'
  ]) {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'Desktop'], {
        encoding: 'utf8',
        windowsHide: true
      })
      const m = out.match(/Desktop\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m)
      if (m) {
        const expanded = m[1].replace(/%([^%]+)%/g, (_, n) => process.env[n] || `%${n}%`)
        if (expanded && !expanded.includes('%')) return path.resolve(expanded)
      }
    } catch {
      /* key missing or reg unavailable — fall through */
    }
  }
  return path.join(os.homedir(), 'Desktop')
}

app.whenReady().then(() => {
  const out = { exePath, desktop: desktopDir(), created: false, path: null, verified: null, note: null }
  try {
    if (!fs.existsSync(exePath)) throw new Error('exe not found: ' + exePath)

    const desktop = out.desktop
    let lnkPath = path.join(desktop, `${baseName}.lnk`)

    // If a same-name shortcut already exists we must decide: refresh it in place
    // (it is OUR earlier bookmark, just pointing at an older build) or use a new
    // name (it belongs to an unrelated program — never clobber those).
    //
    // "Ours" is a shortcut whose target is any ClaudeDesk launcher: the file is
    // named ClaudeDesk.exe, or its description is the one this app writes.
    if (fs.existsSync(lnkPath)) {
      let refreshOurs = false
      try {
        const prev = shell.readShortcutLink(lnkPath)
        const prevTarget = path.resolve(prev.target || '')
        const sameTarget = prevTarget === path.resolve(exePath)
        const basename = path.basename(prevTarget).toLowerCase()
        const desc = String(prev.description || '')
        refreshOurs =
          sameTarget || basename === 'claudedesk.exe' || desc.startsWith('ClaudeDesk - 本机 Claude Code')
        out.previousTarget = prev.target || null
      } catch {
        refreshOurs = false
      }
      if (!refreshOurs) {
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        lnkPath = path.join(desktop, `${baseName}-${stamp}.lnk`)
        out.note = `同名快捷方式属于其他程序，改用 ${path.basename(lnkPath)}`
      } else {
        out.note = out.note || '同名快捷方式属于本应用，已就地刷新指向最新构建'
      }
    }

    const ok = shell.writeShortcutLink(lnkPath, 'create', {
      target: exePath,
      cwd: path.dirname(path.dirname(path.dirname(exePath))), // release/<dir>/ -> project root
      description: 'ClaudeDesk - 本机 Claude Code 桌面工作台',
      icon: exePath,
      iconIndex: 0
    })
    if (!ok) throw new Error('writeShortcutLink returned false')

    const read = shell.readShortcutLink(lnkPath)
    out.created = true
    out.path = lnkPath
    out.verified = {
      target: read.target,
      cwd: read.cwd,
      description: read.description,
      icon: read.icon,
      iconIndex: read.iconIndex
    }
    out.targetMatches = path.resolve(read.target) === path.resolve(exePath)
    out.bytes = fs.statSync(lnkPath).size
  } catch (e) {
    out.error = e.message
  }
  console.log('SHORTCUT_RESULT ' + JSON.stringify(out, null, 2))
  const good = out.created && out.targetMatches
  app.exit(good ? 0 : 1)
})
