const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('amarAura', {
  onPointer: callback => ipcRenderer.on('aura-pointer', (_event, position) => callback(position)),
  onState: callback => ipcRenderer.on('voice-state', (_event, state) => callback(state)),
})
