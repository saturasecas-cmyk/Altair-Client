const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { nativeImage } = require('electron');
const { p, ensure } = require('./paths');
const store = require('./store');

const EXT = /\.(png|jpe?g)$/i;
let cache = { at: 0, list: [] };

function roots() {
  const s = store.getSettings();
  return s.gameDir ? [s.gameDir] : [p.instances()];
}

/** All screenshots of every installed version, newest first. id = "<mc>/<file>". */
function list(force) {
  if (!force && Date.now() - cache.at < 4000) return cache.list;
  const out = [];
  for (const root of roots()) {
    let versions = [];
    try { versions = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (e) { continue; }
    for (const v of versions) {
      const dir = path.join(root, v.name, 'screenshots');
      let files = [];
      try { files = fs.readdirSync(dir); } catch (e) { continue; }
      for (const f of files) {
        if (!EXT.test(f)) continue;
        try {
          const st = fs.statSync(path.join(dir, f));
          out.push({ id: v.name + '/' + f, mc: v.name, name: f, time: st.mtimeMs, size: st.size });
        } catch (e) { /* removed meanwhile */ }
      }
    }
  }
  out.sort((a, b) => b.time - a.time);
  cache = { at: Date.now(), list: out };
  return out;
}

/** Resolves an id to a real path, refusing anything outside the screenshots folders. */
function resolveId(id) {
  const parts = String(id).split('/');
  if (parts.length !== 2 || parts.some((x) => !x || x === '..' || x.includes('\\') || x.includes(':'))) return null;
  for (const root of roots()) {
    const f = path.join(root, parts[0], 'screenshots', parts[1]);
    if (EXT.test(f) && fs.existsSync(f)) return f;
  }
  return null;
}

/** Cached JPEG thumbnail (generated on demand, once per image). Returns a file path. */
function thumbPath(id) {
  const src = resolveId(id);
  if (!src) return null;
  const st = fs.statSync(src);
  const name = crypto.createHash('sha1').update(src + st.mtimeMs + st.size).digest('hex') + '.jpg';
  const out = path.join(ensure(p.thumbs()), name);
  if (!fs.existsSync(out)) {
    const img = nativeImage.createFromPath(src);
    if (img.isEmpty()) return src;
    const size = img.getSize();
    const small = size.width > 360 ? img.resize({ width: 360, quality: 'good' }) : img;
    fs.writeFileSync(out, small.toJPEG(78));
  }
  return out;
}

function fullPath(id) {
  return resolveId(id);
}

const fileUrl = (f) => pathToFileURL(f).toString();

module.exports = { list, thumbPath, fullPath, resolveId, fileUrl };
