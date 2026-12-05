const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('amarVoice', {
  invoke: (action, text) => ipcRenderer.invoke('voice-overlay', { action, text }),
  onState: callback => ipcRenderer.on('voice-state', (_event, state) => callback(state)),
  onFinish: callback => ipcRenderer.on('finish-capture', callback),
  onAudio: callback => ipcRenderer.on('wake-audio', (_event, id, frame) => callback(id, frame)),
})
