const fs = require('fs');
const crypto = require('crypto');
const { safeStorage } = require('electron');
const { p } = require('./paths');
const { readJson, writeJson } = require('./store');

// msmc and minecraft-launcher-core are heavy: they are only loaded when really needed.
const newAuth = () => new (require('msmc').Auth)('select_account');
const offlineAuth = (name) => require('minecraft-launcher-core').Authenticator.getAuth(name);

const runtime = new Map(); // account id -> { auth, at, xbox }

function seal(text) {
  if (safeStorage.isEncryptionAvailable()) return { enc: true, v: safeStorage.encryptString(text).toString('base64') };
  return { enc: false, v: text };
}
function unseal(o) {
  if (!o || !o.v) return null;
  try {
    return o.enc ? safeStorage.decryptString(Buffer.from(o.v, 'base64')) : o.v;
  } catch (e) {
    return null;
  }
}

// ---- storage: { active, accounts: [{ id, type, name, token? }] } (migrates the old single-account file) ----
function load() {
  const data = readJson(p.accounts(), null);
  if (data && Array.isArray(data.accounts)) return data;
  const old = readJson(p.account(), null);
  const fresh = { active: null, accounts: [] };
  if (old && old.name) {
    const id = crypto.randomUUID();
    fresh.accounts.push({ id, type: old.type, name: old.name, token: old.token });
    fresh.active = id;
    writeJson(p.accounts(), fresh);
  }
  return fresh;
}
function save(data) {
  writeJson(p.accounts(), data);
}

function publicList() {
  const d = load();
  return {
    active: d.active,
    accounts: d.accounts.map((a) => ({ id: a.id, type: a.type, name: a.name }))
  };
}

function current() {
  const d = load();
  const a = d.accounts.find((x) => x.id === d.active);
  return a ? { id: a.id, name: a.name, type: a.type } : null;
}

function upsert(entry) {
  const d = load();
  const i = d.accounts.findIndex((a) => a.type === entry.type && a.name.toLowerCase() === entry.name.toLowerCase());
  if (i >= 0) {
    entry.id = d.accounts[i].id;
    d.accounts[i] = entry;
  } else {
    d.accounts.push(entry);
  }
  d.active = entry.id;
  save(d);
  return entry;
}

async function finish(xbox) {
  const mc = await xbox.getMinecraft();
  const auth = mc.mclc();
  const name = (mc.profile && mc.profile.name) || auth.name;
  const entry = upsert({ id: crypto.randomUUID(), type: 'microsoft', name, token: seal(xbox.save()) });
  runtime.set(entry.id, { auth, at: Date.now(), xbox });
  return entry;
}

/** Opens the Microsoft sign-in window and adds (or refreshes) that account as a profile. */
async function addMicrosoft() {
  const xbox = await newAuth().launch('electron');
  return finish(xbox);
}

function addOffline(name) {
  const clean = String(name || 'Altair').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16) || 'Altair';
  return upsert({ id: crypto.randomUUID(), type: 'offline', name: clean });
}

function switchTo(id) {
  const d = load();
  if (d.accounts.some((a) => a.id === id)) {
    d.active = id;
    save(d);
  }
}

function remove(id) {
  const d = load();
  d.accounts = d.accounts.filter((a) => a.id !== id);
  if (d.active === id) d.active = d.accounts.length ? d.accounts[0].id : null;
  runtime.delete(id);
  save(d);
}

/** Returns the MCLC authorization object of the active profile, refreshing the Microsoft token when needed. */
async function getAuthorization() {
  const d = load();
  const a = d.accounts.find((x) => x.id === d.active);
  if (!a) throw new Error('Add a profile first (Microsoft account or offline).');
  if (a.type === 'offline') return offlineAuth(a.name);
  const r = runtime.get(a.id);
  if (r && Date.now() - r.at < 45 * 60 * 1000) return r.auth;
  const token = unseal(a.token);
  if (!token) throw new Error('Your Microsoft session expired. Please sign in again.');
  const xbox = await newAuth().refresh(token);
  const entry = await finish(xbox);
  // finish() made this account the active one; keep the user's choice
  if (entry.id !== a.id) switchTo(a.id);
  return runtime.get(a.id).auth;
}

/** The msmc Xbox session of the active profile (used for the friends list). */
async function getXbox() {
  const d = load();
  const a = d.accounts.find((x) => x.id === d.active);
  if (!a || a.type !== 'microsoft') throw new Error('Select a Microsoft profile to see your friends.');
  await getAuthorization();
  const r = runtime.get(a.id);
  if (!r || !r.xbox) throw new Error('Could not open your Xbox session.');
  return r.xbox;
}

module.exports = { addMicrosoft, addOffline, switchTo, remove, current, publicList, getAuthorization, getXbox };
