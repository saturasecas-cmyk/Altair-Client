// Altair friends: presence, requests, chat and invites through the altair-social Cloudflare Worker.
// Identity is proven with Mojang (session join/hasJoined). The Worker never sees Microsoft or Minecraft tokens.
const fs = require('fs');
const { safeStorage } = require('electron');
const store = require('./store');
const auth = require('./auth');
const { p } = require('./paths');

const BASE = 'https://altair-social.saturasecas.workers.dev';
const PATHS = new Set(['/friends/request', '/friends/respond', '/friends/remove', '/chat/send', '/chat/history', '/invite/send', '/invite/respond']);

let cur = null; // { id, token, uuid, name }
let snap = blank('off');
let timer = null;
let playing = null; // { version, mode }
let syncing = null;
let openChat = null;
let unread = {};
let handlers = { emit: () => {}, windowOpen: () => true };

function blank(status) {
  return { status, me: null, friends: [], incoming: [], outgoing: [], invites: [], unread: {}, error: '' };
}

// ---- tiny encrypted store: { [accountId]: { token, uuid, name, lastMsg } } ----
function readAll() {
  try {
    return JSON.parse(fs.readFileSync(p.social(), 'utf8'));
  } catch (e) {
    return {};
  }
}
function writeAll(d) {
  try {
    fs.writeFileSync(p.social(), JSON.stringify(d));
  } catch (e) { /* best effort */ }
}
const seal = (s) => (safeStorage.isEncryptionAvailable() ? 'e:' + safeStorage.encryptString(s).toString('base64') : 'p:' + Buffer.from(s).toString('base64'));
function unseal(s) {
  try {
    if (s.startsWith('e:')) return safeStorage.decryptString(Buffer.from(s.slice(2), 'base64'));
    return Buffer.from(s.slice(2), 'base64').toString();
  } catch (e) {
    return null;
  }
}

async function http(path, body, token) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(BASE + path, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}),
      body: JSON.stringify(body || {}),
      signal: ctrl.signal
    });
    let j = {};
    try { j = await r.json(); } catch (e) { /* empty body */ }
    if (!r.ok) {
      const err = new Error(j.error || 'Server error ' + r.status);
      err.status = r.status;
      throw err;
    }
    return j;
  } catch (e) {
    if (e.status) throw e;
    throw new Error(e.name === 'AbortError' ? 'The friends server did not respond.' : 'Could not reach the friends server.');
  } finally {
    clearTimeout(t);
  }
}

/** Proves ownership of the Minecraft account (Mojang join + server hasJoined) and gets a launcher session token. */
async function login(acc) {
  const a = await auth.getAuthorization();
  const uuid = String(a.uuid || '').replace(/-/g, '').toLowerCase();
  const { nonce } = await http('/auth/challenge', { name: a.name });
  const jr = await fetch('https://sessionserver.mojang.com/session/minecraft/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accessToken: a.access_token, selectedProfile: uuid, serverId: nonce })
  });
  if (jr.status !== 204 && jr.status !== 200) throw new Error('Minecraft could not verify your account (' + jr.status + '). Try signing in again.');
  const v = await http('/auth/verify', { name: a.name, nonce });
  const all = readAll();
  const prev = all[acc.id] || {};
  all[acc.id] = { token: seal(v.token), uuid: v.uuid, name: v.name, lastMsg: prev.lastMsg };
  writeAll(all);
  cur = { id: acc.id, token: v.token, uuid: v.uuid, name: v.name };
}

function restore(acc) {
  if (cur && cur.id === acc.id) return true;
  const e = readAll()[acc.id];
  const token = e && e.token ? unseal(e.token) : null;
  if (!token) return false;
  cur = { id: acc.id, token, uuid: e.uuid, name: e.name };
  return true;
}

async function call(acc, path, body) {
  try {
    return await http(path, body, cur.token);
  } catch (e) {
    if (e.status !== 401) throw e;
    await login(acc); // session expired: verify again silently and retry once
    return http(path, body, cur.token);
  }
}

function setLast(acc, id) {
  const all = readAll();
  if (all[acc.id]) {
    all[acc.id].lastMsg = id;
    writeAll(all);
  }
}

function push() {
  snap.unread = unread;
  handlers.emit('social', snap);
}

async function doSync() {
  const s = store.getSettings();
  const acc = auth.current();
  if (!s.social) { snap = blank('off'); push(); return; }
  if (!acc || acc.type !== 'microsoft') { snap = blank('needs-microsoft'); push(); return; }
  try {
    if (!restore(acc)) await login(acc);
    const entry = readAll()[acc.id] || {};
    const first = entry.lastMsg === undefined;
    const body = { state: playing ? 'playing' : 'online', version: playing && playing.version, mode: playing && playing.mode, afterMsg: first ? 0 : entry.lastMsg };
    let r = await call(acc, '/sync', body);
    if (first) { // old history is not "unread": skip to the newest message id
      let last = 0;
      let guard = 0;
      while (r.messages.length && guard++ < 10) {
        last = r.messages[r.messages.length - 1].id;
        if (r.messages.length < 100) break;
        r = await call(acc, '/sync', Object.assign(body, { afterMsg: last }));
      }
      setLast(acc, last);
      r.messages = [];
    } else if (r.messages.length) {
      setLast(acc, r.messages[r.messages.length - 1].id);
      const fresh = [];
      for (const m of r.messages) {
        if (openChat !== m.from_uuid) unread[m.from_uuid] = (unread[m.from_uuid] || 0) + 1;
        fresh.push(m);
      }
      handlers.emit('social-msg', fresh);
    }
    snap = { status: 'on', me: r.me, friends: r.friends, incoming: r.incoming, outgoing: r.outgoing, invites: r.invites, unread, error: '' };
  } catch (e) {
    snap = Object.assign({}, snap, { status: snap.status === 'on' ? 'on' : 'error', error: String(e.message || e) });
  }
  push();
}

function sync() {
  if (!syncing) syncing = doSync().finally(() => { syncing = null; });
  return syncing;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    await sync();
    schedule();
  }, playing || !handlers.windowOpen() ? 45000 : 30000);
  if (timer.unref) timer.unref();
}

module.exports = {
  configure(h) { handlers = Object.assign(handlers, h); },
  start() { sync().then(schedule); },
  stop() { clearTimeout(timer); timer = null; },
  state() { snap.unread = unread; return snap; },
  async enable(on) {
    store.saveSettings({ social: !!on });
    if (!on) {
      const acc = auth.current();
      if (cur && acc) { try { await http('/logout', {}, cur.token); } catch (e) { /* ignore */ } }
      cur = null;
      unread = {};
      const all = readAll();
      if (acc) { delete all[acc.id]; writeAll(all); }
      snap = blank('off');
      push();
      clearTimeout(timer);
      return snap;
    }
    await sync();
    schedule();
    return snap;
  },
  async refresh() { await sync(); return snap; },
  setPlaying(info) {
    playing = info || null;
    if (store.getSettings().social) sync().then(schedule);
  },
  accountChanged() {
    cur = null;
    unread = {};
    snap = blank(store.getSettings().social ? 'on' : 'off');
    if (store.getSettings().social) sync().then(schedule); else push();
  },
  async call(path, body) {
    if (!PATHS.has(path)) throw new Error('Unknown request.');
    const acc = auth.current();
    if (!acc || acc.type !== 'microsoft' || !restore(acc)) throw new Error('Friends are not connected.');
    const r = await call(acc, path, body);
    if (path !== '/chat/send' && path !== '/chat/history') sync(); // refresh lists right away
    return r;
  },
  read(uuid) {
    openChat = uuid || null;
    if (uuid && unread[uuid]) { delete unread[uuid]; push(); }
  }
};
