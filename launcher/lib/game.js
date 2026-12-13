const fs = require('fs');
const path = require('path');
const { p, ensure } = require('./paths');
const { ensureJava } = require('./java');
const { ensureForge } = require('./forge');
const { ensureMod } = require('./mod');
const auth = require('./auth');
const fast = require('./fast');

const DEFAULT_JVM = '-XX:+UseG1GC -XX:MaxGCPauseMillis=50 -XX:+UseStringDeduplication';
const MODES = ['vanilla', 'hacks', 'mods', 'all'];

/**
 * Prepares everything in parallel and launches the game. Resolves when the game closes.
 * mode: vanilla (no Forge, no mod) | hacks (menu with hacks only) | mods (menu without hacks) | all.
 */
async function play(entry, repo, settings, ui, join) {
  const mode = MODES.includes(settings.mode) ? settings.mode : 'all';
  const vanilla = mode === 'vanilla';
  const instance = ensure(settings.gameDir ? path.join(settings.gameDir, entry.mc) : p.instance(entry.mc));

  // Each step is labelled so an error says exactly where it happened.
  const step = (name, promise) => promise.catch((e) => {
    ui.log('[' + name + '] ' + (e && e.stack ? e.stack : e));
    throw new Error(name + ': ' + (e && e.message ? e.message : e));
  });
  // Everything independent runs at the same time: login refresh, Java, Forge, mod download.
  const javaPromise = step('Java', ensureJava(entry.java, settings.javaPath, ui));
  javaPromise.catch(() => {});
  const jobs = [step('Login', auth.getAuthorization()), javaPromise];
  jobs.push(vanilla ? Promise.resolve(null) : step('Forge', ensureForge(entry, javaPromise, ui)));
  if (!vanilla) jobs.push(step('Mod', ensureMod(entry, repo, instance, ui)));
  const [authorization, java, forgeId] = await Promise.all(jobs);

  const javaw = java.replace(/java\.exe$/i, 'javaw.exe'); // no console window
  const javaExe = fs.existsSync(javaw) ? javaw : java;
  const ram = settings.ram;
  const configDir = ensure(path.join(p.base(), 'config')); // shared by every version: modules you enable stay on
  const jvm = (settings.jvmArgs === undefined || settings.jvmArgs === null ? DEFAULT_JVM : settings.jvmArgs).split(/\s+/).filter(Boolean);
  const extra = ['-Daltair.configDir=' + configDir, '-Daltair.mode=' + (vanilla ? 'all' : mode)].concat(jvm);
  // Joining a friend's shared world: connect straight to it, and tell the mod where the voice relay is.
  const joining = !!(join && join.ip);
  if (joining && join.voice) extra.push('-Daltair.voice=' + join.ip + ':' + join.voice);
  // Class-data sharing archive (Java 19+): the JVM builds it on the first exit and maps it on every start afterwards.
  if (entry.java >= 21) {
    extra.push('-XX:+AutoCreateSharedArchive', '-XX:SharedArchiveFile=' + path.join(ensure(p.cache()), 'cds-' + entry.mc + '-' + mode + '.jsa'));
  }

  const key = fast.keyOf({ v: 2, mc: entry.mc, forgeId, javaExe, ram, extra, mode, instance, fs: !!settings.fullscreen, w: settings.width, h: settings.height });

  // ---- fast path: replay the recorded command line ----
  if (settings.fastLaunch !== false && !joining) {
    const args = fast.load(entry.mc, mode, key, authorization);
    if (args) {
      ui.status('Starting Minecraft ' + entry.mc + ' (fast launch)...');
      ui.log('Fast launch: ' + args.length + ' arguments replayed.');
      const t0 = Date.now();
      // java.exe (hidden window), not javaw.exe: that way Java's own error messages reach the Log
      const code = await fast.run(java, args, instance, ui);
      if (code === 0 || Date.now() - t0 >= 20000) return code;
      // It died right away: forget the recording and start again with the full launcher so the game still opens
      ui.log('The fast launch exited after ' + Math.round((Date.now() - t0) / 1000) + ' s (code ' + code + '). Starting with the full launcher instead.');
      fast.invalidate(entry.mc, mode);
    }
  }

  // ---- full path: minecraft-launcher-core checks/downloads everything and we record how it started ----
  ui.status(joining ? 'Joining the world on Minecraft ' + entry.mc + '...' : 'Starting Minecraft ' + entry.mc + '...');
  const { Client } = require('minecraft-launcher-core'); // lazy: heavy and only needed here
  const launcher = new Client();
  const opts = {
    authorization,
    root: ensure(p.root()),
    javaPath: javaExe,
    version: vanilla ? { number: entry.mc, type: 'release' } : { number: entry.mc, type: 'release', custom: forgeId },
    memory: { max: ram + 'M', min: Math.round(ram / 2) + 'M' },
    customArgs: extra,
    overrides: { gameDirectory: instance, cwd: instance, detached: false, maxSockets: 8 },
    server: joining ? { host: join.ip, port: String(join.port) } : undefined,
    window: settings.fullscreen ? { fullscreen: true } : { width: settings.width, height: settings.height }
  };
  return new Promise((resolve, reject) => {
    let recorded = null;
    let timer = null;
    launcher.on('arguments', (a) => { recorded = a; });
    launcher.on('debug', (m) => ui.log('[launcher] ' + m));
    launcher.on('data', (m) => {
      ui.log(String(m).trimEnd());
      if (/Setting user|Backend library|LWJGL|Sound engine started|Created: /.test(String(m))) ui.status('Playing Minecraft ' + entry.mc);
    });
    launcher.on('progress', (e) => ui.progress(e.type || 'Files', e.task, e.total));
    launcher.on('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    launcher.launch(opts).then((proc) => {
      if (!proc) return reject(new Error('The launcher could not start the game (see the Log tab).'));
      ui.launched();
      // Record the command line only once the game has proven to start (it is still alive after 20 s).
      timer = setTimeout(() => {
        if (recorded && !joining) {
          try { fast.save(entry.mc, mode, key, recorded, authorization); } catch (e) { ui.log('Could not record the fast launch: ' + e.message); }
        }
      }, 20000);
    }).catch(reject);
  });
}

module.exports = { play, DEFAULT_JVM, MODES };
