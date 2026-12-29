// Digital Tulip - preload bridge. Only geometry loading is exposed.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tulip', {
  loadGeometry: () => ipcRenderer.invoke('tulip:geometry'),
});
