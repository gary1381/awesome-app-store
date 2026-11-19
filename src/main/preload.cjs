// The only bridge between the store page and the engine.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aas', {
  desktop: true,
  invoke: (method, ...args) => ipcRenderer.invoke('aas:invoke', method, args),
  native: (method, ...args) => ipcRenderer.invoke('aas:native', method, args),
  onEvent: (fn) => {
    const handler = (_e, data) => fn(data);
    ipcRenderer.on('aas:event', handler);
    return () => ipcRenderer.off('aas:event', handler);
  },
});
