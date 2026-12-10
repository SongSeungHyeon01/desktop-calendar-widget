const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveTodo: (todo) => ipcRenderer.invoke('todo:save', todo),
  deleteTodo: (id) => ipcRenderer.invoke('todo:delete', id),
  toggleTodo: (id, date) => ipcRenderer.invoke('todo:toggle', id, date),
  starTodo: (id) => ipcRenderer.invoke('todo:star', id),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  googleSetCreds: (creds) => ipcRenderer.invoke('google:setCreds', creds),
  googleConnect: () => ipcRenderer.invoke('google:connect'),
  googleDisconnect: () => ipcRenderer.invoke('google:disconnect'),
  googleSync: () => ipcRenderer.invoke('google:sync'),
  getRange: (from, to) => ipcRenderer.invoke('range:get', from, to),
  toggleFront: () => ipcRenderer.invoke('win:front'),
  setSize: (w, h) => ipcRenderer.invoke('win:setSize', w, h),
  closeWindow: () => ipcRenderer.invoke('win:close'),
  toggleCollapse: (barHeight) => ipcRenderer.invoke('win:collapse', barHeight),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  onState: (cb) => ipcRenderer.on('state:changed', (_e, s) => cb(s)),
  onCommand: (cb) => ipcRenderer.on('command', (_e, c) => cb(c)),
});
