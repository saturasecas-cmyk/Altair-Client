const { contextBridge, ipcRenderer } = require('electron');

const on = (ch, cb) => ipcRenderer.on(ch, (_e, data) => cb(data));
contextBridge.exposeInMainWorld('altair', {
  state: () => ipcRenderer.invoke('state'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  loginMicrosoft: () => ipcRenderer.invoke('login-microsoft'),
  switchAccount: (id) => ipcRenderer.invoke('switch-account', id),
  removeAccount: (id) => ipcRenderer.invoke('remove-account', id),
  galleryList: (force) => ipcRenderer.invoke('gallery-list', force),
  galleryAction: (id, action) => ipcRenderer.invoke('gallery-action', id, action),
  loginOffline: (name) => ipcRenderer.invoke('login-offline', name),
  friends: (force) => ipcRenderer.invoke('friends', force),
  socialState: () => ipcRenderer.invoke('social-state'),
  socialEnable: (on) => ipcRenderer.invoke('social-enable', on),
  socialRefresh: () => ipcRenderer.invoke('social-refresh'),
  socialRead: (uuid) => ipcRenderer.invoke('social-read', uuid),
  socialCall: (path, body) => ipcRenderer.invoke('social-call', path, body),
  onSocial: (cb) => on('social', cb),
  onSocialMsg: (cb) => on('social-msg', cb),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  openFolder: (which) => ipcRenderer.invoke('open-folder', which),
  play: (mc, join) => ipcRenderer.invoke('play', mc, join),
  win: (action) => ipcRenderer.send('win', action),
  onLog: (cb) => on('log', cb),
  onStatus: (cb) => on('status', cb),
  onProgress: (cb) => on('progress', cb),
  onBusy: (cb) => on('busy', cb),
  onLaunched: (cb) => on('launched', cb)
});
