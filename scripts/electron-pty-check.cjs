// Definitive ABI check: load node-pty inside the Electron runtime and spawn a real PTY.
const { app } = require('electron');
app.whenReady().then(() => {
  let ok = false;
  try {
    const pty = require('node-pty');
    console.log('NODE_MODULE_VERSION:', process.versions.modules, 'electron:', process.versions.electron);
    const p = pty.spawn(process.env.ComSpec || 'cmd.exe', ['/c', 'echo ELECTRON_PTY_OK'], {
      name: 'xterm-256color', cols: 80, rows: 24, useConpty: true
    });
    let out = '';
    p.onData(d => { out += d; });
    p.onExit(({ exitCode }) => {
      console.log('EXIT', exitCode);
      console.log('HAS_OUTPUT', out.includes('ELECTRON_PTY_OK'));
      ok = true;
      app.exit(out.includes('ELECTRON_PTY_OK') ? 0 : 3);
    });
    setTimeout(() => { if (!ok) { try{p.kill()}catch{} ; console.log('TIMEOUT'); app.exit(4); } }, 10000);
  } catch (e) {
    console.error('LOAD_FAIL', e.message);
    app.exit(2);
  }
});
