(() => {
  const $ = (id) => document.getElementById(id);
  const A = window.altair;
  const FX = window.altairFx;
  let state = null;
  let busy = false;
  let selected = null;

  // ================= log (capped) =================
  const MAX_LOG = 4000;
  const logEl = $('log');
  let logLines = 0;
  function addLog(chunk) {
    logEl.textContent += chunk + '\n';
    logLines += chunk.split('\n').length;
    if (logLines > MAX_LOG) {
      logEl.textContent = logEl.textContent.split('\n').slice(-MAX_LOG / 2).join('\n');
      logLines = MAX_LOG / 2;
    }
    logEl.scrollTop = logEl.scrollHeight;
  }
  function setStatus(msg, err) {
    $('status').textContent = msg;
    $('status').classList.toggle('err', !!err);
  }
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const gb = (mb) => (mb / 1024 % 1 ? (mb / 1024).toFixed(1) : String(mb / 1024)) + ' GB';

  // ================= navigation + tab animations =================
  const PAGES = ['play', 'gallery', 'friends', 'settings', 'log'];
  let current = 'play';
  function placeIndicator() {
    const b = document.querySelector('.nav.active');
    if (b) $('nav-ind').style.transform = 'translateY(' + (b.offsetTop + (b.offsetHeight - 24) / 2) + 'px)';
  }
  function go(page) {
    if (page === current) return;
    const dir = PAGES.indexOf(page) > PAGES.indexOf(current) ? 'enter-r' : 'enter-l';
    document.querySelectorAll('.nav').forEach((x) => x.classList.toggle('active', x.dataset.page === page));
    PAGES.forEach((p) => $('page-' + p).classList.toggle('hidden', p !== page));
    const pg = $('page-' + page);
    pg.classList.remove('enter-r', 'enter-l');
    pg.querySelectorAll('.stg').forEach((s) => Array.from(s.children).slice(0, 14).forEach((c, i) => c.style.setProperty('--i', i)));
    void pg.offsetWidth; // restart the CSS animation
    pg.classList.add(dir);
    current = page;
    placeIndicator();
    if (page === 'friends') setFriendsTab(ftab);
    if (page === 'gallery') loadGallery(false);
  }
  document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));
  $('btn-min').addEventListener('click', () => A.win('min'));
  $('btn-close').addEventListener('click', () => A.win('close'));

  // ================= modals =================
  const modals = ['modal', 'pmodal', 'lightbox'];
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }
  modals.forEach((id) => $(id).addEventListener('mousedown', (e) => { if (e.target === $(id)) closeModal(id); }));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') modals.forEach(closeModal);
    if (!$('lightbox').classList.contains('hidden')) {
      if (e.key === 'ArrowRight') lbStep(1);
      if (e.key === 'ArrowLeft') lbStep(-1);
      if (e.key === 'Delete') lbDelete();
    }
  });

  // ================= versions =================
  const GROUPS = [['26.x', (v) => v.mc.startsWith('26.')], ['1.21.x', (v) => v.mc.startsWith('1.21')], ['1.20.x', (v) => v.mc.startsWith('1.20')]];
  function renderVersions() {
    const box = $('versions');
    box.textContent = '';
    for (const [label, test] of GROUPS) {
      const row = el('div', 'vgroup');
      row.appendChild(el('span', '', label));
      state.versions.filter(test).reverse().forEach((v) => {
        const b = el('button', 'chip' + (v.mc === selected ? ' sel' : '') + (v.installed ? ' inst' : ''), v.mc);
        b.dataset.mc = v.mc;
        row.appendChild(b);
      });
      box.appendChild(row);
    }
    renderInfo();
  }
  $('versions').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b || busy) return;
    selected = b.dataset.mc;
    document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('sel', c.dataset.mc === selected));
    renderInfo();
    closeModal('modal');
    const r = $('btn-version').getBoundingClientRect();
    FX && FX.burst(r.left + r.width / 2, r.top + r.height / 2, 10);
  });
  $('btn-version').addEventListener('click', () => { if (!busy) { openModal('modal'); const s = document.querySelector('.chip.sel'); if (s) s.focus(); } });
  $('modal-close').addEventListener('click', () => closeModal('modal'));

  function pill(text, cls) { return el('span', 'pill' + (cls ? ' ' + cls : ''), text); }
  function renderInfo() {
    const v = state.versions.find((x) => x.mc === selected);
    const box = $('vinfo');
    box.textContent = '';
    if (!v) return;
    $('vname').textContent = v.mc;
    const vanilla = state.settings.mode === 'vanilla';
    box.append(pill('Minecraft ' + v.mc), vanilla ? pill('No Forge') : pill('Forge ' + v.forge), pill('Java ' + v.java), pill(gb(state.settings.ram) + ' RAM'),
      v.installed ? pill('Installed', 'ok') : pill('Downloads on first play'));
  }

  // ================= game mode =================
  const MODE_DESC = {
    vanilla: 'Plain Minecraft: no Forge, no Altair. The fastest start.',
    hacks: 'Altair with only the Hacks category in its menu.',
    mods: 'Altair with Mods, Textures and Settings (no hacks).',
    all: 'Everything in the Altair menu.'
  };
  function renderMode() {
    const m = state.settings.mode || 'all';
    document.querySelectorAll('#modes button').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === m);
      b.setAttribute('aria-checked', b.dataset.mode === m ? 'true' : 'false');
    });
    $('mode-desc').textContent = MODE_DESC[m];
  }
  $('modes').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || busy) return;
    state = await A.saveSettings({ mode: b.dataset.mode });
    renderMode();
    renderInfo();
    const r = b.getBoundingClientRect();
    FX && FX.burst(r.left + r.width / 2, r.top + r.height / 2, 8);
  });

  // ================= profiles =================
  function avatarOf(name) { return (name || '?').charAt(0).toUpperCase(); }
  function renderAccount() {
    const acc = state.account;
    $('who').textContent = '';
    if (acc) {
      $('who').append(el('span', '', acc.name), el('small', '', acc.type === 'microsoft' ? 'Microsoft account' : 'Offline profile'));
    } else {
      $('who').textContent = 'No profile';
    }
    $('avatar').textContent = acc ? avatarOf(acc.name) : '?';
    if (!acc || acc.type !== 'microsoft') friends = null;
  }
  function renderProfiles() {
    const box = $('plist');
    box.textContent = '';
    if (!state.accounts.length) box.appendChild(el('div', 'hint', 'No profiles yet. Add a Microsoft account or an offline profile below.'));
    for (const a of state.accounts) {
      const row = el('div', 'prow' + (state.account && state.account.id === a.id ? ' active' : ''));
      row.dataset.id = a.id;
      const who = el('div', 'who');
      who.append(el('span', '', a.name), el('small', '', a.type === 'microsoft' ? 'Microsoft account' : 'Offline profile'));
      const x = el('button', 'x', '×');
      x.title = 'Remove profile';
      x.dataset.remove = a.id;
      row.append(el('div', 'avatar', avatarOf(a.name)), who, x);
      box.appendChild(row);
    }
  }
  $('account').addEventListener('click', () => { renderProfiles(); $('pmsg').textContent = ''; openModal('pmodal'); });
  $('pmodal-close').addEventListener('click', () => closeModal('pmodal'));
  $('plist').addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      state = await A.removeAccount(rm.dataset.remove);
      friends = null;
      renderAccount(); renderProfiles();
      return;
    }
    const row = e.target.closest('.prow');
    if (row) {
      state = await A.switchAccount(row.dataset.id);
      friends = null;
      renderAccount(); renderProfiles();
      closeModal('pmodal');
      setStatus('Profile: ' + state.account.name);
    }
  });
  $('btn-login').addEventListener('click', async () => {
    $('pmsg').textContent = 'Opening Microsoft sign-in...';
    const r = await A.loginMicrosoft();
    if (r.ok) { state = r.state; friends = null; renderAccount(); renderProfiles(); $('pmsg').textContent = 'Signed in as ' + state.account.name + '.'; }
    else $('pmsg').textContent = 'Sign-in failed: ' + r.error;
  });
  $('btn-offline').addEventListener('click', async () => {
    state = await A.loginOffline($('set-offline').value || 'Altair');
    friends = null;
    renderAccount(); renderProfiles();
    $('pmsg').textContent = 'Offline profile added: you cannot join servers that require authentication with it.';
  });

  // ================= play =================
  $('btn-play').addEventListener('click', async (e) => {
    if (busy) return;
    if (!state.account) { setStatus('Add a profile first (click your profile, bottom left).', true); openModal('pmodal'); renderProfiles(); return; }
    const r0 = $('btn-play').getBoundingClientRect();
    FX && FX.burst(e.clientX || r0.left + r0.width / 2, e.clientY || r0.top + r0.height / 2, 38);
    setBusy(true);
    setStatus('Preparing...');
    const r = await A.play(selected);
    // On success the window is closed while Minecraft runs and recreated afterwards; this code only runs on errors.
    setBusy(false);
    if (r && r.ok) { state = r.state; render(); }
    else if (r) setStatus('Error: ' + r.error, true);
  });
  function setBusy(v) {
    busy = v;
    $('btn-play').disabled = v;
    $('btn-version').disabled = v;
    $('play-label').textContent = v ? 'WORKING...' : 'PLAY';
    if (!v) $('progress').classList.add('hidden');
  }

  // ================= friends =================
  let friends = null;
  let friendsLoading = false;
  function friendsMessage(text, err) {
    const box = $('flist');
    box.textContent = '';
    box.appendChild(el('div', 'fempty' + (err ? ' err' : ''), text));
  }
  function drawFriends() {
    const box = $('flist');
    box.textContent = '';
    const q = $('fsearch').value.trim().toLowerCase();
    const list = (friends || []).filter((f) => !q || f.name.toLowerCase().includes(q) || f.realName.toLowerCase().includes(q));
    $('fcount').textContent = friends ? friends.filter((f) => f.online).length + ' online / ' + friends.length : '';
    if (friends && !list.length) box.appendChild(el('div', 'fempty', friends.length ? 'No friends match your search.' : 'Your friends list is empty.'));
    const frag = document.createDocumentFragment();
    for (const f of list) {
      const row = el('div', 'frow');
      const pic = el('div', 'fpic');
      if (f.pic) {
        const img = el('img');
        img.src = f.pic; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.loading = 'lazy';
        img.onerror = () => img.remove();
        pic.appendChild(img);
      }
      pic.appendChild(el('i', 'fdot' + (f.online ? ' on' : '')));
      const info = el('div', 'finfo');
      const name = el('div', 'fname', (f.favorite ? '★ ' : '') + f.name);
      if (f.realName) name.appendChild(el('small', '', f.realName));
      info.append(name, el('div', 'fstatus' + (f.online ? ' on' : ''), f.status));
      row.append(pic, info);
      frag.appendChild(row);
    }
    box.appendChild(frag);
  }
  async function loadFriends(force) {
    if (friendsLoading) return;
    if (!state || !state.account || state.account.type !== 'microsoft') {
      friends = null;
      $('fcount').textContent = '';
      friendsMessage('Select a Microsoft profile (bottom left) to see your Xbox friends.');
      return;
    }
    if (friends && !force) { drawFriends(); return; }
    friendsLoading = true;
    friendsMessage('Loading friends...');
    const r = await A.friends(!!force);
    friendsLoading = false;
    if (r.ok) { friends = r.friends; drawFriends(); } else friendsMessage('Could not load your friends: ' + r.error, true);
  }
  $('btn-frefresh').addEventListener('click', () => loadFriends(true));
  $('fsearch').addEventListener('input', () => { if (friends) drawFriends(); });

  // ================= Altair friends (launcher accounts) =================
  const MODE_NAME = { vanilla: 'vanilla', hacks: 'hacks only', mods: 'mods only', all: 'all modules' };
  let soc = { status: 'off', friends: [], incoming: [], outgoing: [], invites: [], unread: {}, error: '' };
  let ftab = 'altair';
  let chatWith = null;
  const seenInvites = new Set();
  const avatar = (uuid) => 'https://crafatar.com/avatars/' + uuid + '?size=44&overlay';
  function ago(ts) {
    if (!ts) return 'Offline';
    const m = Math.floor((Date.now() - ts) / 60000);
    if (m < 1) return 'Offline';
    if (m < 60) return 'Last seen ' + m + ' min ago';
    if (m < 1440) return 'Last seen ' + Math.floor(m / 60) + ' h ago';
    return 'Last seen ' + Math.floor(m / 1440) + ' d ago';
  }
  function sbtn(label, cls, fn) {
    const b = el('button', 'ghost small ' + (cls || ''), label);
    b.addEventListener('click', fn);
    return b;
  }
  function toast(text, buttons, ms) {
    const t = el('div', 'toast');
    t.appendChild(el('span', '', text));
    for (const [label, fn] of buttons || []) {
      const b = el('button', 'ghost small', label);
      b.addEventListener('click', () => { t.remove(); fn(); });
      t.appendChild(b);
    }
    const box = $('toasts');
    box.appendChild(t);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => t.remove(), ms || 8000);
  }
  function updateBadge() {
    const n = Object.values(soc.unread || {}).reduce((a, b) => a + b, 0) + (soc.incoming || []).length + (soc.invites || []).filter((i) => !seenInvites.has(i.id)).length;
    const b = $('fbadge');
    b.textContent = n > 9 ? '9+' : String(n);
    b.classList.toggle('hidden', !n);
  }
  function scNote(text, err) {
    const n = $('sc-note');
    n.textContent = text || '';
    n.classList.toggle('err', !!err);
  }
  function drawSocial() {
    updateBadge();
    if (current !== 'friends' || ftab !== 'altair') return;
    const msg = $('sc-msg');
    msg.textContent = '';
    const main = $('sc-main');
    const acc = state && state.account;
    if (soc.status === 'off' || soc.status === 'needs-microsoft' || (soc.status === 'error' && !soc.me)) {
      main.classList.add('hidden');
      if (!acc || acc.type !== 'microsoft') {
        msg.textContent = 'Altair friends need a Microsoft profile. Select or add one (bottom left): your account is verified with Mojang so nobody can use your name.';
      } else if (soc.status === 'error') {
        msg.append(el('div', 'err', soc.error || 'Could not connect.'), sbtn('Retry', '', async () => { soc = await A.socialRefresh(); drawSocial(); }));
      } else {
        msg.append(el('div', '', 'Add friends, see when they are online and which version they play, chat and invite them to play. Your Minecraft name is verified with Mojang and shared with the Altair friends server; no password or token is ever sent.'));
        const b = el('button', 'primary mt', 'Enable Altair friends');
        b.addEventListener('click', async () => {
          b.disabled = true;
          b.textContent = 'Connecting...';
          soc = await A.socialEnable(true);
          drawSocial();
        });
        msg.appendChild(b);
      }
      $('fcount').textContent = '';
      return;
    }
    main.classList.remove('hidden');
    $('fcount').textContent = soc.friends.filter((f) => f.online).length + ' online / ' + soc.friends.length;
    if (soc.error) scNote(soc.error, true);
    else if (!$('sc-note').dataset.keep) scNote('Signed in as ' + (soc.me ? soc.me.name : ''));
    // requests
    const rq = $('sc-reqs');
    rq.textContent = '';
    for (const r of soc.incoming) {
      const row = el('div', 'frow req');
      row.append(el('div', 'finfo', ''), sbtn('Accept', 'ok', () => respond(r.uuid, true)), sbtn('Decline', 'danger', () => respond(r.uuid, false)));
      row.firstChild.append(el('div', 'fname', r.name), el('div', 'fstatus', 'wants to be your friend'));
      rq.appendChild(row);
    }
    for (const r of soc.outgoing) {
      const row = el('div', 'frow req');
      row.append(el('div', 'finfo', ''), sbtn('Cancel', '', () => respond(r.uuid, false)));
      row.firstChild.append(el('div', 'fname', r.name), el('div', 'fstatus', 'request sent'));
      rq.appendChild(row);
    }
    // friends
    const rank = (f) => (f.state === 'playing' ? 0 : f.online ? 1 : 2);
    const list = soc.friends.slice().sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const box = $('sc-list');
    box.textContent = '';
    if (!list.length) box.appendChild(el('div', 'fempty', 'No friends yet. Add one by their Minecraft name: they need to have enabled Altair friends too.'));
    const frag = document.createDocumentFragment();
    for (const f of list) {
      const row = el('div', 'frow');
      const pic = el('div', 'fpic');
      const img = el('img');
      img.src = avatar(f.uuid); img.alt = ''; img.referrerPolicy = 'no-referrer'; img.loading = 'lazy';
      img.onerror = () => img.remove();
      pic.append(img, el('i', 'fdot' + (f.online ? ' on' : '')));
      const info = el('div', 'finfo');
      info.append(el('div', 'fname', f.name),
        el('div', 'fstatus' + (f.online ? ' on' : ''), f.state === 'playing' ? 'Playing Minecraft ' + f.version + ' · ' + (MODE_NAME[f.mode] || f.mode) + (f.host ? ' · world open' : '') : f.online ? 'Online in the launcher' : ago(f.lastSeen)));
      const acts = el('div', 'facts');
      const n = soc.unread[f.uuid] || 0;
      if (f.host) acts.appendChild(sbtn('Join', 'ok', () => joinWorld(f.host, f.version, f.mode, f.name, f.uuid)));
      const chat = sbtn('Chat', '', () => openChatWith(f));
      if (n) chat.appendChild(el('b', 'nbadge inline', String(n)));
      const inv = sbtn('Invite', '', () => invite(f));
      inv.disabled = !f.online;
      acts.append(chat, inv, sbtn('✕', 'danger', () => removeFriend(f)));
      row.append(pic, info, acts);
      frag.appendChild(row);
    }
    box.appendChild(frag);
  }
  async function scCall(path, body) {
    const r = await A.socialCall(path, body);
    if (!r.ok) { scNote(r.error, true); toast(r.error); }
    return r;
  }
  async function respond(uuid, accept) {
    const r = await scCall('/friends/respond', { uuid, accept });
    if (r.ok) { soc = await A.socialRefresh(); drawSocial(); }
  }
  async function removeFriend(f) {
    if (!confirm('Remove ' + f.name + ' from your friends?')) return;
    const r = await scCall('/friends/remove', { uuid: f.uuid });
    if (r.ok) { soc = await A.socialRefresh(); drawSocial(); }
  }
  async function invite(f) {
    const r = await scCall('/invite/send', { to: f.uuid, version: state.settings.version, mode: state.settings.mode || 'all' });
    if (r.ok) toast('Invite sent to ' + f.name + ' (' + state.settings.version + ', ' + (MODE_NAME[state.settings.mode] || 'all modules') + ').');
  }
  $('sc-addbtn').addEventListener('click', async () => {
    const name = $('sc-name').value.trim();
    if (!name) return;
    const r = await scCall('/friends/request', { name });
    if (r.ok) {
      $('sc-name').value = '';
      scNote(r.data.accepted ? 'You are now friends with ' + r.data.name + '.' : 'Request sent to ' + r.data.name + '.');
      $('sc-note').dataset.keep = '1';
      setTimeout(() => { delete $('sc-note').dataset.keep; }, 6000);
      soc = await A.socialRefresh();
      drawSocial();
    }
  });
  $('sc-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('sc-addbtn').click(); });
  $('sc-off').addEventListener('click', async () => {
    if (!confirm('Disconnect from Altair friends? Your friends list stays on the server and comes back when you enable it again.')) return;
    soc = await A.socialEnable(false);
    drawSocial();
  });
  // join a friend's shared world: same version and mode, straight into their world, with proximity voice
  async function joinWorld(host, version, mode, name, hostUuid) {
    if (busy) return;
    if (!state.account) { setStatus('Add a profile first.', true); return; }
    if (!state.versions.some((v) => v.mc === version)) { toast('This launcher does not know version ' + version + '.'); return; }
    state = await A.saveSettings({ version, mode: mode === 'vanilla' ? 'all' : mode });
    selected = version;
    renderMode();
    renderInfo();
    go('play');
    setBusy(true);
    setStatus('Joining ' + name + "'s world...");
    const r = await A.play(version, Object.assign({}, host, { hostUuid }));
    setBusy(false);
    if (r && r.ok) { state = r.state; render(); } else if (r) setStatus('Error: ' + r.error, true);
  }
  // invites: toast with Accept / Decline; accepting selects the same version and mode, then you press PLAY
  function showInvites() {
    for (const i of soc.invites || []) {
      if (seenInvites.has(i.id)) continue;
      seenInvites.add(i.id);
      toast(i.from_name + (i.host ? ' invites you to join their world on Minecraft ' : ' invites you to play Minecraft ') + i.version + ' (' + (MODE_NAME[i.mode] || i.mode) + ')', [
        [i.host ? 'Join world' : 'Accept', async () => {
          A.socialCall('/invite/respond', { id: i.id, accept: true });
          if (i.host) { joinWorld(i.host, i.version, i.mode, i.from_name, i.from_uuid); return; }
          if (state.versions.some((v) => v.mc === i.version)) {
            state = await A.saveSettings({ version: i.version, mode: i.mode });
            selected = i.version;
            renderMode();
            renderInfo();
            go('play');
            setStatus('Invite accepted: ' + i.version + ' (' + (MODE_NAME[i.mode] || i.mode) + ') is ready. Press PLAY.');
          } else toast('This launcher does not know version ' + i.version + '.');
        }],
        ['Decline', () => A.socialCall('/invite/respond', { id: i.id, accept: false })]
      ], 30000);
    }
  }
  // chat
  function bubble(m, mine) {
    const b = el('div', 'bub' + (mine ? ' mine' : ''), m.body);
    const t = new Date(m.ts);
    b.title = t.toLocaleString();
    return b;
  }
  async function openChatWith(f) {
    chatWith = f;
    $('chat-title').textContent = f.name;
    $('chat-err').textContent = '';
    $('chat-log').textContent = '';
    $('cmodal').classList.remove('hidden');
    $('chat-input').focus();
    A.socialRead(f.uuid);
    const r = await A.socialCall('/chat/history', { with: f.uuid });
    if (!chatWith || chatWith.uuid !== f.uuid) return;
    if (!r.ok) { $('chat-err').textContent = r.error; return; }
    const log = $('chat-log');
    for (const m of r.data.messages) log.appendChild(bubble(m, m.from_uuid !== f.uuid));
    if (!r.data.messages.length) log.appendChild(el('div', 'fempty', 'No messages yet. Say hi!'));
    log.scrollTop = log.scrollHeight;
    drawSocial();
  }
  function closeChat() {
    chatWith = null;
    A.socialRead(null);
    $('cmodal').classList.add('hidden');
  }
  $('cmodal-close').addEventListener('click', closeChat);
  $('cmodal').addEventListener('mousedown', (e) => { if (e.target === $('cmodal')) closeChat(); });
  async function sendChat() {
    const text = $('chat-input').value.trim();
    if (!text || !chatWith) return;
    $('chat-input').value = '';
    const r = await A.socialCall('/chat/send', { to: chatWith.uuid, text });
    if (!r.ok) { $('chat-err').textContent = r.error; $('chat-input').value = text; return; }
    $('chat-err').textContent = '';
    const log = $('chat-log');
    if (log.querySelector('.fempty')) log.textContent = '';
    log.appendChild(bubble({ body: text, ts: r.data.ts }, true));
    log.scrollTop = log.scrollHeight;
  }
  $('chat-btn').addEventListener('click', sendChat);
  $('chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
  A.onSocialMsg((msgs) => {
    for (const m of msgs) {
      if (chatWith && m.from_uuid === chatWith.uuid) {
        const log = $('chat-log');
        if (log.querySelector('.fempty')) log.textContent = '';
        log.appendChild(bubble(m, false));
        log.scrollTop = log.scrollHeight;
        A.socialRead(chatWith.uuid);
      } else toast(m.from_name + ': ' + (m.body.length > 60 ? m.body.slice(0, 60) + '...' : m.body), [['Open', () => { const f = soc.friends.find((x) => x.uuid === m.from_uuid); go('friends'); if (f) openChatWith(f); }]]);
    }
  });
  A.onSocial((s) => { soc = s; drawSocial(); showInvites(); });
  A.socialState().then((s) => { soc = s; updateBadge(); showInvites(); });
  function setFriendsTab(tab) {
    ftab = tab;
    document.querySelectorAll('#ftabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $('fpane-altair').classList.toggle('hidden', tab !== 'altair');
    $('fpane-xbox').classList.toggle('hidden', tab !== 'xbox');
    if (tab === 'xbox') { $('fcount').textContent = ''; loadFriends(false); } else { drawSocial(); if (soc.status === 'on') A.socialRefresh().then((s) => { soc = s; drawSocial(); }); }
  }
  $('ftabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setFriendsTab(b.dataset.tab); });

  // ================= screenshot gallery =================
  let shots = [];
  let shown = [];
  let lbIndex = -1;
  const urlOf = (kind, id) => 'altair://' + kind + '/' + id.split('/').map(encodeURIComponent).join('/');
  async function loadGallery(force) {
    shots = await A.galleryList(!!force);
    const sel = $('gfilter');
    const keep = sel.value || 'all';
    sel.textContent = '';
    const versions = Array.from(new Set(shots.map((s) => s.mc)));
    sel.appendChild(Object.assign(el('option', '', 'All versions'), { value: 'all' }));
    versions.forEach((v) => sel.appendChild(Object.assign(el('option', '', v), { value: v })));
    sel.value = versions.includes(keep) ? keep : 'all';
    drawGallery();
  }
  function drawGallery() {
    const f = $('gfilter').value;
    shown = shots.filter((s) => f === 'all' || s.mc === f);
    $('gcount').textContent = shots.length ? shown.length + ' screenshots' : '';
    const grid = $('ggrid');
    grid.textContent = '';
    if (!shown.length) {
      grid.appendChild(el('div', 'gempty', 'No screenshots yet. Press F2 in Minecraft to take one: they show up here automatically.'));
      return;
    }
    const frag = document.createDocumentFragment();
    shown.forEach((s, i) => {
      const b = el('button', 'gitem');
      b.dataset.i = i;
      const img = el('img');
      img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
      img.src = urlOf('thumb', s.id);
      img.onload = () => img.classList.add('ok');
      b.append(img, el('span', '', s.mc));
      frag.appendChild(b);
    });
    grid.appendChild(frag);
  }
  $('ggrid').addEventListener('click', (e) => {
    const b = e.target.closest('.gitem');
    if (b) lbShow(parseInt(b.dataset.i, 10));
  });
  $('gfilter').addEventListener('change', drawGallery);
  $('btn-grefresh').addEventListener('click', () => loadGallery(true));
  $('btn-gfolder').addEventListener('click', () => A.openFolder('instances'));

  function lbShow(i) {
    if (i < 0 || i >= shown.length) return;
    lbIndex = i;
    const s = shown[i];
    $('lb-img').src = urlOf('full', s.id);
    $('lb-title').textContent = s.mc + '  ·  ' + s.name + '  ·  ' + new Date(s.time).toLocaleString();
    $('lb-prev').style.visibility = i > 0 ? 'visible' : 'hidden';
    $('lb-next').style.visibility = i < shown.length - 1 ? 'visible' : 'hidden';
    openModal('lightbox');
  }
  function lbStep(d) { lbShow(lbIndex + d); }
  async function lbDelete() {
    const s = shown[lbIndex];
    if (!s) return;
    await A.galleryAction(s.id, 'delete'); // goes to the Recycle Bin
    shots = shots.filter((x) => x.id !== s.id);
    drawGallery();
    if (shown.length) lbShow(Math.min(lbIndex, shown.length - 1)); else closeModal('lightbox');
  }
  $('lb-prev').addEventListener('click', () => lbStep(-1));
  $('lb-next').addEventListener('click', () => lbStep(1));
  $('lb-close').addEventListener('click', () => closeModal('lightbox'));
  $('lb-del').addEventListener('click', lbDelete);
  $('lb-copy').addEventListener('click', async () => { await A.galleryAction(shown[lbIndex].id, 'copy'); $('lb-title').textContent = 'Copied to the clipboard'; });
  $('lb-show').addEventListener('click', () => A.galleryAction(shown[lbIndex].id, 'show'));
  $('lb-open').addEventListener('click', () => A.galleryAction(shown[lbIndex].id, 'open'));

  // ================= settings =================
  function ramLabel() { $('ram-out').textContent = gb(parseInt($('set-ram').value, 10)); }
  $('set-ram').addEventListener('input', ramLabel);
  $('set-fx').addEventListener('change', () => FX && FX.setLevel($('set-fx').value)); // live preview
  $('btn-dir').addEventListener('click', async () => { const d = await A.pickFolder(); if (d) $('set-dir').value = d; });
  $('btn-dir-clear').addEventListener('click', () => { $('set-dir').value = ''; });
  $('btn-open').addEventListener('click', () => A.openFolder('base'));
  $('btn-save').addEventListener('click', async () => {
    state = await A.saveSettings({
      ram: parseInt($('set-ram').value, 10) || 4096,
      width: parseInt($('set-w').value, 10) || 1280,
      height: parseInt($('set-h').value, 10) || 720,
      fullscreen: $('set-full').checked,
      fx: $('set-fx').value,
      fastLaunch: $('set-fast').checked,
      gameDir: $('set-dir').value,
      javaPath: $('set-java').value.trim(),
      jvmArgs: $('set-jvm').value.trim()
    });
    render();
    $('saved').textContent = 'Saved';
    $('saved').classList.add('ok');
    setTimeout(() => { $('saved').textContent = ''; }, 2000);
  });
  $('btn-copylog').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(logEl.textContent); $('copied').textContent = 'Copied'; $('copied').classList.add('ok'); } catch (e) {
      const r = document.createRange(); r.selectNodeContents(logEl); getSelection().removeAllRanges(); getSelection().addRange(r); $('copied').textContent = 'Selected: press Ctrl+C';
    }
    setTimeout(() => { $('copied').textContent = ''; }, 2500);
  });

  // ================= render all =================
  function render() {
    renderAccount();
    if (!selected || !state.versions.some((v) => v.mc === selected)) {
      selected = state.versions.some((v) => v.mc === state.settings.version) ? state.settings.version : state.versions[state.versions.length - 1].mc;
    }
    renderVersions();
    renderMode();
    const s = state.settings;
    const max = Math.max(2048, Math.min(32768, Math.floor((state.sysRam || 16384) * 0.75 / 512) * 512));
    $('set-ram').max = max;
    $('set-ram').value = Math.min(s.ram, max);
    ramLabel();
    $('ram-hint').textContent = 'Your PC has ' + Math.round((state.sysRam || 0) / 1024) + ' GB. 3-6 GB is enough for most versions.';
    $('set-w').value = s.width;
    $('set-h').value = s.height;
    $('set-full').checked = !!s.fullscreen;
    $('set-fx').value = s.fx || 'normal';
    $('set-fast').checked = s.fastLaunch !== false;
    $('set-dir').value = s.gameDir || '';
    $('set-java').value = s.javaPath || '';
    $('set-jvm').value = s.jvmArgs === undefined ? '' : s.jvmArgs;
    $('lver').textContent = 'v' + state.version;
    $('notice').textContent = 'Launcher folder: ' + state.base;
    FX && FX.setLevel(s.fx || 'normal');
  }

  // ================= events from the main process =================
  A.onLog(addLog);
  A.onStatus((m) => setStatus(m, /^Error/.test(m)));
  A.onBusy(setBusy);
  A.onLaunched(() => {});
  A.onProgress(({ label, done, total, active }) => {
    if (!active) { $('progress').classList.add('hidden'); return; }
    $('progress').classList.remove('hidden');
    $('bar').style.width = (total ? Math.min(100, Math.round((done / total) * 100)) : 0) + '%';
    if (total && total > 1000) setStatus(label + ': ' + (done / 1048576).toFixed(1) + ' / ' + (total / 1048576).toFixed(1) + ' MB');
    else if (total) setStatus(label + ': ' + done + ' / ' + total);
  });

  A.state().then((s) => {
    state = s;
    render();
    placeIndicator();
    const pg = $('page-play');
    pg.querySelectorAll('.stg').forEach((x) => Array.from(x.children).slice(0, 14).forEach((c, i) => c.style.setProperty('--i', i)));
    pg.classList.add('enter-r'); // the first page animates in too
  });
})();
