const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petSize', {
  get: () => ipcRenderer.invoke('size:get'),
  set: (height) => ipcRenderer.send('size:set', height),
  reset: () => ipcRenderer.send('size:reset'),
  close: () => ipcRenderer.send('control:close'),
  onChanged: (callback) => ipcRenderer.on('size:changed', (_event, value) => callback(value)),
});
