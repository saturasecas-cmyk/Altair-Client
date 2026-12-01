// Plan B for shared worlds: when the host's router does not allow direct connections, game and voice traffic
// go through the Altair relay (Cloudflare Durable Object) over a WebSocket. The host's launcher bridges the relay to the
// local game/voice ports; a guest's launcher opens local ports that the game connects to.
const net = require('net');
const dgram = require('dgram');
const WebSocket = require('ws');

const WS_BASE = 'wss://altair-social.saturasecas.workers.dev';
const FLUSH_MS = 15; // small TCP chunks are batched: fewer WebSocket messages (the free plan counts them)
const KIND = { DATA: 0, UDP: 1, OPEN: 2, CLOSE: 3, JOINED: 250, LEFT: 251 };

function batcher(send) {
  let chunks = [];
  let size = 0;
  let timer = null;
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (!chunks.length) return;
    const data = Buffer.concat(chunks);
    chunks = [];
    size = 0;
    send(data);
  };
  return {
    push(b) {
      chunks.push(b);
      size += b.length;
      if (size > 256 * 1024) flush();
      else if (!timer) timer = setTimeout(flush, FLUSH_MS);
    },
    flush,
    cancel() { clearTimeout(timer); chunks = []; }
  };
}

function connectsTo(ip, port, ms) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** Host side: stays connected to the relay and bridges every guest to the local game and voice ports. */
function startHost({ getToken, gamePort, voicePort, log }) {
  let ws = null;
  let stopped = false;
  let retry = null;
  const guests = new Map(); // gid -> { tcp, co, udp }

  const out = (gid, kind, payload) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const head = Buffer.alloc(3);
    head.writeUInt16BE(gid, 0);
    head[2] = kind;
    ws.send(payload ? Buffer.concat([head, payload]) : head);
  };
  const drop = (gid) => {
    const g = guests.get(gid);
    if (!g) return;
    guests.delete(gid);
    if (g.co) g.co.cancel();
    if (g.tcp) g.tcp.destroy();
    if (g.udp) { try { g.udp.close(); } catch (e) { /* closed */ } }
  };
  const handle = (gid, kind, pl) => {
    if (kind === KIND.JOINED) { guests.set(gid, {}); return; }
    if (kind === KIND.LEFT) { drop(gid); return; }
    const g = guests.get(gid);
    if (!g) return;
    if (kind === KIND.OPEN) {
      if (g.tcp) g.tcp.destroy();
      const s = net.connect(gamePort, '127.0.0.1');
      s.setNoDelay(true);
      g.tcp = s;
      g.co = batcher((d) => out(gid, KIND.DATA, d));
      s.on('data', (d) => g.co.push(d));
      s.on('close', () => { g.co.flush(); out(gid, KIND.CLOSE); });
      s.on('error', () => {});
    } else if (kind === KIND.DATA) {
      if (g.tcp) g.tcp.write(pl);
    } else if (kind === KIND.CLOSE) {
      if (g.tcp) { g.tcp.destroy(); g.tcp = null; }
    } else if (kind === KIND.UDP && voicePort) {
      if (!g.udp) {
        g.udp = dgram.createSocket('udp4');
        g.udp.on('message', (m) => out(gid, KIND.UDP, m));
        g.udp.on('error', () => {});
      }
      g.udp.send(pl, voicePort, '127.0.0.1');
    }
  };
  const connect = () => {
    if (stopped) return;
    const token = getToken();
    if (!token) { retry = setTimeout(connect, 5000); return; }
    ws = new WebSocket(WS_BASE + '/relay/host', { headers: { authorization: 'Bearer ' + token } });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const b = Buffer.from(data);
      if (b.length >= 3) handle(b.readUInt16BE(0), b[2], b.subarray(3));
    });
    ws.on('close', () => {
      for (const gid of [...guests.keys()]) drop(gid);
      if (!stopped) retry = setTimeout(connect, 3000);
    });
    ws.on('error', (e) => log && log('[relay] ' + e.message));
    ws.on('unexpected-response', (_req, res) => { log && log('[relay] HTTP ' + res.statusCode); });
  };
  connect();
  return {
    stop() {
      stopped = true;
      clearTimeout(retry);
      for (const gid of [...guests.keys()]) drop(gid);
      try { ws && ws.close(); } catch (e) { /* closed */ }
    }
  };
}

/** Guest side: opens 127.0.0.1 ports (TCP for the game, UDP for voice) that are tunnelled to the host. */
function joinVia({ token, hostUuid, log }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_BASE + '/relay/join?host=' + hostUuid, { headers: { authorization: 'Bearer ' + token } });
    let tcpServer = null;
    let udp = null;
    let cur = null;
    let peer = null;
    let settled = false;
    const close = () => {
      try { ws.close(); } catch (e) { /* closed */ }
      if (cur) cur.destroy();
      if (tcpServer) tcpServer.close();
      if (udp) { try { udp.close(); } catch (e) { /* closed */ } }
    };
    const send = (kind, payload) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(payload ? Buffer.concat([Buffer.from([kind]), payload]) : Buffer.from([kind]));
    };
    ws.on('unexpected-response', (_req, res) => {
      settled = true;
      reject(new Error(res.statusCode === 409 ? 'The host is not connected to the relay.' : 'The relay refused the connection (' + res.statusCode + ').'));
    });
    ws.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    ws.on('close', () => { close(); if (!settled) { settled = true; reject(new Error('The relay closed the connection.')); } });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const b = Buffer.from(data);
      if (!b.length) return;
      if (b[0] === KIND.DATA && cur) cur.write(b.subarray(1));
      else if (b[0] === KIND.CLOSE && cur) cur.destroy();
      else if (b[0] === KIND.UDP && udp && peer) udp.send(b.subarray(1), peer.port, peer.address);
    });
    ws.on('open', () => {
      const co = batcher((d) => send(KIND.DATA, d));
      tcpServer = net.createServer((sock) => {
        if (cur) { sock.destroy(); return; }
        cur = sock;
        sock.setNoDelay(true);
        send(KIND.OPEN);
        sock.on('data', (d) => co.push(d));
        sock.on('close', () => { co.flush(); send(KIND.CLOSE); cur = null; });
        sock.on('error', () => {});
      });
      udp = dgram.createSocket('udp4');
      udp.on('message', (m, rinfo) => { peer = rinfo; send(KIND.UDP, m); });
      udp.on('error', () => {});
      udp.bind(0, '127.0.0.1', () => {
        tcpServer.listen(0, '127.0.0.1', () => {
          settled = true;
          log && log('Relay ready: game 127.0.0.1:' + tcpServer.address().port + ', voice udp ' + udp.address().port);
          resolve({ port: tcpServer.address().port, voicePort: udp.address().port, close });
        });
      });
    });
  });
}

module.exports = { startHost, joinVia, connectsTo };
