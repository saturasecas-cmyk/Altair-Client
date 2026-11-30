// Altair Social: friends, presence, chat and invites for Altair Launcher.
// Identity is verified with Mojang (join / hasJoined), so nobody can register a Minecraft name that is not theirs.
// The Worker never sees or stores Microsoft/Minecraft tokens.

const ONLINE_MS = 75 * 1000;
const MODES = ['vanilla', 'hacks', 'mods', 'all'];

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const err = (status, message) => json({ error: message }, status);

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const pair = (x, y) => (x < y ? [x, y] : [y, x]);

async function auth(request, env) {
  const h = request.headers.get('authorization') || '';
  if (!h.startsWith('Bearer ')) return null;
  const hash = await sha(h.slice(7));
  const now = Date.now();
  const row = await env.DB.prepare('SELECT s.uuid, s.expires, u.name FROM sessions s JOIN users u ON u.uuid = s.uuid WHERE s.hash = ?').bind(hash).first();
  if (!row || row.expires < now) return null;
  return { uuid: row.uuid, name: row.name, hash };
}

async function body(request) {
  try {
    const t = await request.text();
    if (t.length > 4000) return {};
    return JSON.parse(t || '{}');
  } catch (e) {
    return {};
  }
}

async function areFriends(env, a, b) {
  const [x, y] = pair(a, b);
  const r = await env.DB.prepare("SELECT status FROM friends WHERE a = ? AND b = ? AND status = 'accepted'").bind(x, y).first();
  return !!r;
}

const routes = {
  // ---- identity ----
  async 'POST /auth/challenge'(req, env) {
    const { name } = await body(req);
    if (!/^[A-Za-z0-9_]{3,16}$/.test(String(name || ''))) return err(400, 'Invalid Minecraft name');
    const nonce = rand(16);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM nonces WHERE expires < ?').bind(now),
      env.DB.prepare('INSERT INTO nonces(nonce, name_lc, expires) VALUES(?, ?, ?)').bind(nonce, name.toLowerCase(), now + 120000)
    ]);
    return json({ nonce });
  },

  async 'POST /auth/verify'(req, env) {
    const { name, nonce } = await body(req);
    if (!/^[A-Za-z0-9_]{3,16}$/.test(String(name || '')) || !/^[a-f0-9]{32}$/.test(String(nonce || ''))) return err(400, 'Invalid request');
    const row = await env.DB.prepare('SELECT name_lc, expires FROM nonces WHERE nonce = ?').bind(nonce).first();
    await env.DB.prepare('DELETE FROM nonces WHERE nonce = ?').bind(nonce).run(); // single use
    if (!row || row.expires < Date.now() || row.name_lc !== name.toLowerCase()) return err(401, 'Challenge expired');
    const res = await fetch('https://sessionserver.mojang.com/session/minecraft/hasJoined?username=' + encodeURIComponent(name) + '&serverId=' + nonce);
    if (res.status !== 200) return err(401, 'Minecraft could not verify this account');
    const prof = await res.json();
    const uuid = String(prof.id || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(uuid)) return err(401, 'Minecraft could not verify this account');
    const now = Date.now();
    const token = rand(32);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users(uuid, name, name_lc, created, last_seen, state) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(uuid) DO UPDATE SET name = excluded.name, name_lc = excluded.name_lc')
        .bind(uuid, prof.name, String(prof.name).toLowerCase(), now, now, 'online'),
      env.DB.prepare('INSERT INTO sessions(hash, uuid, expires) VALUES(?, ?, ?)').bind(await sha(token), uuid, now + 30 * 86400000),
      env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now)
    ]);
    return json({ token, uuid, name: prof.name });
  },

  async 'POST /logout'(req, env, me) {
    await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(me.hash).run();
    await env.DB.prepare("UPDATE users SET state = 'offline', last_seen = 0 WHERE uuid = ?").bind(me.uuid).run();
    return json({ ok: true });
  },

  // ---- heartbeat + everything the launcher needs in one call ----
  async 'POST /sync'(req, env, me) {
    const b = await body(req);
    const now = Date.now();
    const state = b.state === 'playing' ? 'playing' : 'online';
    const version = /^[0-9A-Za-z.\-]{1,16}$/.test(String(b.version || '')) ? b.version : null;
    const mode = MODES.includes(b.mode) ? b.mode : null;
    const afterMsg = Number.isInteger(b.afterMsg) ? b.afterMsg : 0;
    const h = b.host || {};
    const hosting = state === 'playing' && /^(\d{1,3}\.){3}\d{1,3}$/.test(String(h.ip || '')) && Number.isInteger(h.port) && h.port > 1023 && h.port < 65536;
    const voice = hosting && Number.isInteger(h.voice) && h.voice > 1023 && h.voice < 65536 ? h.voice : null;

    const [, friends, incoming, outgoing, msgs, invites] = await env.DB.batch([
      env.DB.prepare('UPDATE users SET last_seen = ?, state = ?, version = ?, mode = ?, host_ip = ?, host_port = ?, voice_port = ? WHERE uuid = ?').bind(now, state, state === 'playing' ? version : null, state === 'playing' ? mode : null, hosting ? h.ip : null, hosting ? h.port : null, voice, me.uuid),
      env.DB.prepare(`SELECT u.uuid, u.name, u.last_seen, u.state, u.version, u.mode, u.host_ip, u.host_port, u.voice_port FROM friends f
        JOIN users u ON u.uuid = CASE WHEN f.a = ?1 THEN f.b ELSE f.a END
        WHERE (f.a = ?1 OR f.b = ?1) AND f.status = 'accepted'`).bind(me.uuid),
      env.DB.prepare(`SELECT u.uuid, u.name, f.created FROM friends f JOIN users u ON u.uuid = f.requester
        WHERE (f.a = ?1 OR f.b = ?1) AND f.status = 'pending' AND f.requester != ?1`).bind(me.uuid),
      env.DB.prepare(`SELECT u.uuid, u.name, f.created FROM friends f JOIN users u ON u.uuid = CASE WHEN f.a = ?1 THEN f.b ELSE f.a END
        WHERE (f.a = ?1 OR f.b = ?1) AND f.status = 'pending' AND f.requester = ?1`).bind(me.uuid),
      env.DB.prepare(`SELECT m.id, m.from_uuid, u.name AS from_name, m.body, m.ts FROM messages m JOIN users u ON u.uuid = m.from_uuid
        WHERE m.to_uuid = ?1 AND m.id > ?2 ORDER BY m.id LIMIT 100`).bind(me.uuid, afterMsg),
      env.DB.prepare(`SELECT i.id, i.from_uuid, u.name AS from_name, i.version, i.mode, i.ts, u.host_ip, u.host_port, u.voice_port, u.last_seen FROM invites i JOIN users u ON u.uuid = i.from_uuid
        WHERE i.to_uuid = ?1 AND i.state = 'pending' AND i.ts > ?2 ORDER BY i.id DESC LIMIT 20`).bind(me.uuid, now - 10 * 60000)
    ]);

    if (Math.random() < 0.02) { // light housekeeping
      await env.DB.batch([
        env.DB.prepare('DELETE FROM messages WHERE ts < ?').bind(now - 30 * 86400000),
        env.DB.prepare('DELETE FROM invites WHERE ts < ?').bind(now - 86400000)
      ]);
    }
    return json({
      me: { uuid: me.uuid, name: me.name },
      now,
      friends: friends.results.map((f) => {
        const online = f.last_seen > now - ONLINE_MS;
        return { uuid: f.uuid, name: f.name, online, state: online ? f.state : 'offline', version: online && f.state === 'playing' ? f.version : null, mode: online && f.state === 'playing' ? f.mode : null, host: online && f.state === 'playing' && f.host_port ? { ip: f.host_ip, port: f.host_port, voice: f.voice_port } : null, lastSeen: f.last_seen };
      }),
      incoming: incoming.results,
      outgoing: outgoing.results,
      messages: msgs.results,
      invites: invites.results.map((i) => ({ id: i.id, from_uuid: i.from_uuid, from_name: i.from_name, version: i.version, mode: i.mode, ts: i.ts, host: i.host_port && i.last_seen > now - ONLINE_MS ? { ip: i.host_ip, port: i.host_port, voice: i.voice_port } : null }))
    });
  },

  // ---- friends ----
  async 'POST /friends/request'(req, env, me) {
    const { name } = await body(req);
    if (!/^[A-Za-z0-9_]{3,16}$/.test(String(name || ''))) return err(400, 'Invalid name');
    const target = await env.DB.prepare('SELECT uuid, name FROM users WHERE name_lc = ?').bind(name.toLowerCase()).first();
    if (!target) return err(404, name + ' has not used Altair Launcher yet');
    if (target.uuid === me.uuid) return err(400, 'That is you');
    const [a, b] = pair(me.uuid, target.uuid);
    const row = await env.DB.prepare('SELECT status, requester FROM friends WHERE a = ? AND b = ?').bind(a, b).first();
    if (row && row.status === 'accepted') return err(409, 'You are already friends');
    if (row && row.requester === me.uuid) return err(409, 'Request already sent');
    if (row) { // they had asked you first: accept
      await env.DB.prepare("UPDATE friends SET status = 'accepted' WHERE a = ? AND b = ?").bind(a, b).run();
      return json({ ok: true, accepted: true, name: target.name });
    }
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM friends WHERE a = ?1 OR b = ?1').bind(me.uuid).first();
    if (count.n >= 200) return err(400, 'Friend limit reached');
    await env.DB.prepare("INSERT INTO friends(a, b, status, requester, created) VALUES(?, ?, 'pending', ?, ?)").bind(a, b, me.uuid, Date.now()).run();
    return json({ ok: true, accepted: false, name: target.name });
  },

  async 'POST /friends/respond'(req, env, me) {
    const { uuid, accept } = await body(req);
    if (!/^[a-f0-9]{32}$/.test(String(uuid || ''))) return err(400, 'Invalid request');
    const [a, b] = pair(me.uuid, uuid);
    if (accept) await env.DB.prepare("UPDATE friends SET status = 'accepted' WHERE a = ? AND b = ? AND status = 'pending' AND requester = ?").bind(a, b, uuid).run();
    else await env.DB.prepare("DELETE FROM friends WHERE a = ? AND b = ? AND status = 'pending'").bind(a, b).run();
    return json({ ok: true });
  },

  async 'POST /friends/remove'(req, env, me) {
    const { uuid } = await body(req);
    if (!/^[a-f0-9]{32}$/.test(String(uuid || ''))) return err(400, 'Invalid request');
    const [a, b] = pair(me.uuid, uuid);
    await env.DB.prepare('DELETE FROM friends WHERE a = ? AND b = ?').bind(a, b).run();
    return json({ ok: true });
  },

  // ---- chat ----
  async 'POST /chat/send'(req, env, me) {
    const { to, text } = await body(req);
    const msg = String(text || '').trim();
    if (!/^[a-f0-9]{32}$/.test(String(to || '')) || !msg || msg.length > 500) return err(400, 'Invalid message');
    if (!(await areFriends(env, me.uuid, to))) return err(403, 'You can only message friends');
    const now = Date.now();
    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE from_uuid = ? AND ts > ?').bind(me.uuid, now - 60000).first();
    if (recent.n >= 30) return err(429, 'Slow down a little');
    const r = await env.DB.prepare('INSERT INTO messages(from_uuid, to_uuid, body, ts) VALUES(?, ?, ?, ?)').bind(me.uuid, to, msg, now).run();
    return json({ ok: true, id: r.meta.last_row_id, ts: now });
  },

  async 'POST /chat/history'(req, env, me) {
    const { with: other, before } = await body(req);
    if (!/^[a-f0-9]{32}$/.test(String(other || ''))) return err(400, 'Invalid request');
    if (!(await areFriends(env, me.uuid, other))) return err(403, 'Not friends');
    const rows = await env.DB.prepare(`SELECT id, from_uuid, body, ts FROM messages
      WHERE ((from_uuid = ?1 AND to_uuid = ?2) OR (from_uuid = ?2 AND to_uuid = ?1)) AND id < ?3 ORDER BY id DESC LIMIT 50`)
      .bind(me.uuid, other, Number.isInteger(before) ? before : 9e15).all();
    return json({ messages: rows.results.reverse() });
  },

  // ---- invites ----
  async 'POST /invite/send'(req, env, me) {
    const { to, version, mode } = await body(req);
    if (!/^[a-f0-9]{32}$/.test(String(to || '')) || !/^[0-9A-Za-z.\-]{1,16}$/.test(String(version || '')) || !MODES.includes(mode)) return err(400, 'Invalid invite');
    if (!(await areFriends(env, me.uuid, to))) return err(403, 'You can only invite friends');
    const now = Date.now();
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE from_uuid = ? AND to_uuid = ? AND ts > ?").bind(me.uuid, to, now - 30000).first();
    if (recent.n > 0) return err(429, 'Wait a few seconds before inviting again');
    await env.DB.prepare('INSERT INTO invites(from_uuid, to_uuid, version, mode, ts) VALUES(?, ?, ?, ?, ?)').bind(me.uuid, to, version, mode, now).run();
    return json({ ok: true });
  },

  async 'POST /invite/respond'(req, env, me) {
    const { id, accept } = await body(req);
    if (!Number.isInteger(id)) return err(400, 'Invalid request');
    await env.DB.prepare('UPDATE invites SET state = ? WHERE id = ? AND to_uuid = ?').bind(accept ? 'accepted' : 'declined', id, me.uuid).run();
    return json({ ok: true });
  }
};

const PUBLIC = new Set(['POST /auth/challenge', 'POST /auth/verify']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') return json({ service: 'altair-social', ok: true });
    const key = request.method + ' ' + url.pathname;
    const handler = routes[key];
    if (!handler) return err(404, 'Not found');
    try {
      let me = null;
      if (!PUBLIC.has(key)) {
        me = await auth(request, env);
        if (!me) return err(401, 'Sign in again');
      }
      return await handler(request, env, me);
    } catch (e) {
      return err(500, 'Server error');
    }
  }
};
