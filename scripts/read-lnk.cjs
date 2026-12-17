const { app, shell } = require('electron')
const fs = require('node:fs')
app.whenReady().then(() => {
  const out = []
  for (const f of process.argv.slice(2)) {
    try {
      const r = shell.readShortcutLink(f)
      out.push({ file: f, target: r.target, cwd: r.cwd, desc: r.description })
    } catch (e) { out.push({ file: f, error: e.message }) }
  }
  console.log(JSON.stringify(out, null, 2))
  app.exit(0)
})
