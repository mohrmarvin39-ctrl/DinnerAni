const { contextBridge, ipcRenderer, webUtils } = require('electron');
const api = { path: f => webUtils.getPathForFile(f), progress: cb => ipcRenderer.on('progress', (_, t) => cb(t)) };
for (const n of ['load','save','pick','image','import','remove','convert','folder','audio']) api[n] = (...a) => ipcRenderer.invoke(n, ...a);
contextBridge.exposeInMainWorld('api', api);
