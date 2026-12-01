// Runs in the isolated preload world: it shares the DOM, so it can turn a left press into
// a window drag (driven by the main process) and a right click into the pet menu. It also
// exposes the tiny bridge the pet page uses for the microphone toggle.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  onMic: (callback) => {
    ipcRenderer.removeAllListeners('pet:mic');
    ipcRenderer.on('pet:mic', (_event, enabled) => callback(Boolean(enabled)));
  },
  report: (state) => ipcRenderer.send('pet:state', state),
  version: () => process.versions.electron,
});

let dragging = false;

function attach() {
  document.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    ipcRenderer.send('pet:drag-start');
  });
  // The main process moves the window from the OS cursor, so this only ends the drag.
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    ipcRenderer.send('pet:drag-end');
  });
  window.addEventListener('blur', () => {
    if (!dragging) return;
    dragging = false;
    ipcRenderer.send('pet:drag-end');
  });
  document.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    ipcRenderer.send('pet:menu');
  });
  document.documentElement.style.background = 'transparent';
  if (document.body) document.body.style.background = 'transparent';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', attach, { once: true });
} else {
  attach();
}
