const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { p, ensure } = require('./paths');
const { readJson, writeJson } = require('./store');

/**
 * Fast launch: the first launch of a version goes through minecraft-launcher-core, which checks and downloads every
 * file. We record the exact Java arguments it used. From then on we start Java directly with those arguments (only the
 * login values are swapped), skipping thousands of file checks. If anything is missing we fall back to the slow path.
 */

const file = (mc, mode) => path.join(ensure(p.cache()), 'launch-' + mc + '-' + mode + '.json');

function keyOf(parts) {
  return crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex');
}

/** Replaces the login values with placeholders (exact element match only, so paths are never touched). */
function mask(args, auth) {
  const map = new Map([[String(auth.access_token), '{{TOKEN}}'], [String(auth.uuid), '{{UUID}}'], [String(auth.name), '{{NAME}}']]);
  return args.map((a) => (map.has(a) && a.length > 0 ? map.get(a) : a));
}
function unmask(args, auth) {
  const map = { '{{TOKEN}}': auth.access_token, '{{UUID}}': auth.uuid, '{{NAME}}': auth.name };
  return args.map((a) => (Object.prototype.hasOwnProperty.call(map, a) ? String(map[a]) : a));
}

/** Every file/dir the game needs on disk according to the saved arguments. */
function requiredPaths(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-cp' || a === '-classpath' || a === '-p' || a === '--module-path') && args[i + 1]) {
      out.push(...args[i + 1].split(';').filter(Boolean));
    }
    if (a.startsWith('-Djava.library.path=')) out.push(a.slice('-Djava.library.path='.length));
  }
  return out;
}

function save(mc, mode, key, args, auth) {
  writeJson(file(mc, mode), { key, args: mask(args.map(String), auth) }); // MCLC may hand over numbers (window size)
}

function load(mc, mode, key, auth) {
  const d = readJson(file(mc, mode), null);
  if (!d || d.key !== key || !Array.isArray(d.args)) return null;
  const args = unmask(d.args.map(String), auth);
  for (const f of requiredPaths(args)) {
    if (!fs.existsSync(f)) return null; // something was deleted: use the full launcher again
  }
  const lib = args.find((a) => a.startsWith('-Djava.library.path='));
  if (lib) {
    try {
      if (!fs.readdirSync(lib.slice('-Djava.library.path='.length)).length) return null;
    } catch (e) {
      return null;
    }
  }
  return args;
}

function invalidate(mc, mode) {
  fs.rmSync(file(mc, mode), { force: true });
}

/** Starts Java directly. Resolves with the exit code when the game closes. */
function run(javaExe, args, cwd, ui) {
  return new Promise((resolve, reject) => {
    const child = spawn(javaExe, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const lines = (stream) => {
      let buf = '';
      stream.on('data', (d) => {
        buf += d.toString();
        const parts = buf.split(/\r?\n/);
        buf = parts.pop();
        parts.forEach((l) => l && ui.log(l));
      });
    };
    lines(child.stdout);
    lines(child.stderr);
    child.on('error', reject);
    child.on('spawn', () => ui.launched());
    child.on('close', (code) => resolve(code));
  });
}

module.exports = { keyOf, save, load, invalidate, run };
