const { contextBridge, ipcRenderer } = require('electron')
let audioContext, playback
ipcRenderer.on('speech-play', async (_event,{id,pcm}) => {
  const current = playback = {id}
  try {
    audioContext ||= new AudioContext()
    await audioContext.resume()
    if (playback !== current) return
    const buffer = audioContext.createBuffer(1,pcm.length,16000)
    buffer.copyToChannel(Float32Array.from(pcm,n=>n/32768),0)
    const source = current.source = audioContext.createBufferSource()
    source.buffer = buffer
    source.connect(audioContext.destination)
    source.onended = () => {
      source.disconnect()
      if (playback === current) { playback = null; ipcRenderer.send('speech-finished',{id,ok:true}) }
    }
    source.start()
  } catch { if (playback === current) { playback = null; ipcRenderer.send('speech-finished',{id,ok:false}) } }
})
ipcRenderer.on('speech-stop',(_event,id)=>{
  if (playback?.id !== id) return
  const source = playback.source
  playback = null
  source?.stop()
})
contextBridge.exposeInMainWorld('personalAI', {
  invoke: (action, payload) => ipcRenderer.invoke('assistant', { action, payload }),
  onState: callback => { ipcRenderer.on('state', (_event, state) => callback(state)) },
  onNotice: callback => { ipcRenderer.on('notice', (_event, text) => callback(text)) },
  onFocus: callback => { ipcRenderer.on('focus-command', () => callback()) },
})
