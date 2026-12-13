const { app, BrowserWindow, ipcMain, shell, dialog, protocol, net, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./lib/store');
const { p, ensure } = require('./lib/paths');
const auth = require('./lib/auth');
const forge = require('./lib/forge');
const mod = require('./lib/mod');
const manifest = require('./versions.json');

let win = null;
let busy = false;

const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);

// Log lines are batched (one IPC message every 100 ms) so a chatty game cannot flood the UI.
let logBuf = [];
let logHistory = []; // survives the window being closed while the game runs
let lastStatus = 'Ready.';
let gameRunning = false;
let logTimer = null;
function flushLog() {
  logTimer = null;
  if (logBuf.length) {
    send('log', logBuf.join('\n'));
    logHistory.push(...logBuf);
    if (logHistory.length > 2000) logHistory = logHistory.slice(-1000);
  }
  logBuf = [];
}
// Parallel downloads are aggregated into a single progress bar (max ~10 updates per second).
const tasks = new Map();
let lastProg = 0;
function emitProgress(force) {
  const now = Date.now();
  if (!force && now - lastProg < 100) return;
  lastProg = now;
  let done = 0;
  let total = 0;
  const labels = [];
  for (const [label, t] of tasks) {
    labels.push(label);
    done += t.done;
    total += t.total;
  }
  send('progress', { label: labels.join(' + '), done, total, active: tasks.size });
}
// The log also goes to launcher.log (in the launcher folder) so it survives closing the launcher or a game crash.
let logFile = null;
function writeLogFile(line) {
  try {
    const fs = require('fs');
    if (!logFile) {
      logFile = require('path').join(require('./lib/paths').p.base(), 'launcher.log');
      try { if (fs.statSync(logFile).size > 1024 * 1024) fs.writeFileSync(logFile, ''); } catch (e) { /* new file */ }
      fs.appendFileSync(logFile, '\n===== ' + new Date().toISOString() + ' =====\n');
    }
    fs.appendFileSync(logFile, line + '\n');
  } catch (e) { /* logging must never break the launcher */ }
}
const ui = {
  log: (m) => {
    logBuf.push(String(m));
    writeLogFile(String(m));
    if (!logTimer) logTimer = setTimeout(flushLog, 100);
  },
  status: (m) => {
    lastStatus = String(m);
    writeLogFile('[status] ' + lastStatus);
    send('status', lastStatus);
  },
  progress: (label, done, total) => {
    tasks.set(label, { done: done || 0, total: total || 0 });
    emitProgress(false);
  },
  done: (label) => {
    tasks.delete(label);
    emitProgress(true);
  },
  launched: () => {
    tasks.clear();
    emitProgress(true);
    // Close the window while Minecraft runs: frees the whole renderer process. It is recreated when the game exits.
    gameRunning = true;
    require('./lib/social').setPlaying({ version: store.getSettings().version, mode: store.getSettings().mode });
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }
};

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 700,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    show: false,
    backgroundColor: '#070b22',
    title: 'Altair Launcher',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  win.webContents.once('did-finish-load', () => {
    if (logHistory.length) send('log', logHistory.join('\n'));
    send('status', lastStatus);
    setTimeout(prewarm, 300);
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

/** Runs after the window is visible so that pressing Play later is instant. */
function prewarm() {
  if (busy) return;
  auth.getAuthorization().catch(() => {}); // refreshes and caches the Microsoft token
}

function stateFor() {
  const settings = store.getSettings();
  const names = forge.listVersions(p.root()); // one directory read for all versions
  return {
    settings,
    account: auth.current(),
    accounts: auth.publicList().accounts,
    repo: manifest.repo,
    versions: manifest.versions.map((v) => {
      const inst = settings.gameDir ? path.join(settings.gameDir, v.mc) : p.instance(v.mc);
      return Object.assign({}, v, { installed: forge.isInstalled(v, names) && !!mod.installedJar(inst) });
    }),
    base: p.base(),
    version: app.getVersion(),
    sysRam: Math.floor(require('os').totalmem() / 1048576)
  };
}

protocol.registerSchemesAsPrivileged([{ scheme: 'altair', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// A launcher does not need the GPU process: saves RAM and startup time.
app.disableHardwareAcceleration();

function registerProtocol() {
  const gallery = require('./lib/gallery');
  // altair://thumb/<mc>/<file>  and  altair://full/<mc>/<file>  (screenshot gallery, only inside the screenshots folders)
  protocol.handle('altair', async (req) => {
    try {
      const u = new URL(req.url);
      const id = decodeURIComponent(u.pathname.replace(/^\//, ''));
      const file = u.hostname === 'thumb' ? gallery.thumbPath(id) : gallery.fullPath(id);
      if (!file) return new Response('not found', { status: 404 });
      return net.fetch(gallery.fileUrl(file));
    } catch (e) {
      return new Response('error', { status: 500 });
    }
  });
}

app.whenReady().then(() => {
  registerProtocol();
  if (!app.requestSingleInstanceLock()) return app.quit();
  createWindow();
  const social = require('./lib/social');
  social.configure({ emit: send, windowOpen: () => !!win && !win.isDestroyed() });
  if (store.getSettings().social) setTimeout(() => social.start(), 1500);
});
app.on('window-all-closed', () => {
  if (!gameRunning) app.quit(); // keep the process alive while the game runs so we can reopen
});

ipcMain.handle('state', () => stateFor());
ipcMain.handle('save-settings', (_e, patch) => {
  store.saveSettings(patch);
  return stateFor();
});
ipcMain.handle('login-microsoft', async () => {
  try {
    await auth.addMicrosoft();
    require('./lib/social').accountChanged();
    return { ok: true, state: stateFor() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
ipcMain.handle('login-offline', (_e, name) => {
  auth.addOffline(name);
  return stateFor();
});
ipcMain.handle('switch-account', (_e, id) => {
  auth.switchTo(id);
  setTimeout(prewarm, 100);
  require('./lib/social').accountChanged();
  return stateFor();
});
ipcMain.handle('remove-account', (_e, id) => {
  auth.remove(id);
  require('./lib/social').accountChanged();
  return stateFor();
});
ipcMain.handle('social-state', () => require('./lib/social').state());
ipcMain.handle('social-enable', (_e, on) => require('./lib/social').enable(on));
ipcMain.handle('social-refresh', () => require('./lib/social').refresh());
ipcMain.handle('social-read', (_e, uuid) => require('./lib/social').read(uuid));
ipcMain.handle('social-call', async (_e, path, body) => {
  try {
    return { ok: true, data: await require('./lib/social').call(path, body) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
ipcMain.handle('gallery-list', (_e, force) => require('./lib/gallery').list(!!force));
ipcMain.handle('gallery-action', async (_e, id, action) => {
  const gallery = require('./lib/gallery');
  const file = gallery.resolveId(id);
  if (!file) return { ok: false, error: 'File not found' };
  if (action === 'copy') clipboard.writeImage(nativeImage.createFromPath(file));
  else if (action === 'show') shell.showItemInFolder(file);
  else if (action === 'open') await shell.openPath(file);
  else if (action === 'delete') await shell.trashItem(file);
  return { ok: true };
});
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('open-folder', (_e, which) => {
  const s = store.getSettings();
  const dir = which === 'base' ? p.base() : which === 'instances' ? (s.gameDir || p.instances()) : (s.gameDir || p.instances());
  ensure(dir);
  shell.openPath(dir);
});
ipcMain.handle('play', async (_e, mc, joinReq) => {
  const { play } = require('./lib/game'); // lazy: keeps startup fast
  if (busy) return { ok: false, error: 'Another operation is already running.' };
  const entry = manifest.versions.find((v) => v.mc === mc);
  if (!entry) return { ok: false, error: 'Unknown version: ' + mc };
  busy = true;
  let relayConn = null;
  store.saveSettings({ version: mc });
  try {
    send('busy', true);
    let join = null;
    const jr = joinReq || {};
    if (jr.port && Number.isInteger(jr.port) && jr.port > 1023 && jr.port < 65536) {
      const ipOk = /^(\d{1,3}\.){3}\d{1,3}$/.test(String(jr.ip || ''));
      const voice = Number.isInteger(jr.voice) ? jr.voice : 0;
      const relay = require('./lib/relay');
      if (ipOk) {
        ui.status('Checking the connection to the world...');
        if (await relay.connectsTo(jr.ip, jr.port, 3500)) join = { ip: jr.ip, port: jr.port, voice };
      }
      if (!join) { // the router did not let us in: go through the Altair relay
        const token = require('./lib/social').sessionToken();
        if (!jr.relay || !token || !/^[a-f0-9]{32}$/.test(String(jr.hostUuid || ''))) throw new Error('Could not reach that world. Turn on Altair friends and try again.');
        ui.status('Connecting through the Altair relay...');
        relayConn = await relay.joinVia({ token, hostUuid: jr.hostUuid, log: ui.log });
        join = { ip: '127.0.0.1', port: relayConn.port, voice: voice ? relayConn.voicePort : 0 };
      }
    }
    const code = await play(entry, manifest.repo, store.getSettings(), ui, join);
    flushLog();
    ui.status('Minecraft closed (exit code ' + code + ').');
    return { ok: true, code, state: stateFor() };
  } catch (e) {
    const msg = String(e && e.message || e);
    ui.log('ERROR: ' + msg);
    ui.status('Error: ' + msg);
    return { ok: false, error: msg };
  } finally {
    if (relayConn) relayConn.close();
    busy = false;
    tasks.clear();
    flushLog();
    send('busy', false);
    gameRunning = false;
    require('./lib/social').setPlaying(null);
    if (!win || win.isDestroyed()) createWindow(); // the game closed: bring the launcher back
    else {
      win.show();
      win.restore();
    }
  }
});
ipcMain.on('win', (_e, action) => {
  if (!win) return;
  if (action === 'min') win.minimize();
  if (action === 'close') win.close();
});
