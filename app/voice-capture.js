// Called only by the compact panel. The main process owns each capture ID.
let capture
function releaseCapture() {
  const old = capture
  capture = null
  document.body.style.removeProperty('--voice-scale')
  if (!old) return
  old.processor?.disconnect()
  old.stream?.getTracks().forEach(track => track.stop())
  if (old.ctx) void old.ctx.close().catch(() => {})
}
function finishCapture(reason) {
  const active = capture
  if (!active) return
  if (active.fast && active.endpoint.started) streamSamples(active)
  releaseCapture()
  let pcm
  if ((reason === 'finish' || reason === 'limit') && active.endpoint.started) {
    pcm = new Int16Array(active.length)
    let offset = 0
    for (const chunk of active.chunks) { pcm.set(chunk, offset); offset += chunk.length }
    const first = Math.max(0, Math.floor((active.endpoint.firstVoice - 0.35) * 16000))
    const end = Math.ceil((active.endpoint.lastVoice + 0.3) * 16000)
    pcm = pcm.slice(first, end)
  }
  void window.amarVoice.invoke('captured', { id: active.id, pcm, reason }).catch(() => {})
}
function streamSamples(active) {
  const frames = active.chunks.slice(active.sent)
  if (!frames.length) return
  const pcm = new Int16Array(frames.reduce((sum, frame) => sum + frame.length, 0))
  let offset = 0
  for (const frame of frames) { pcm.set(frame, offset); offset += frame.length }
  active.sent = active.chunks.length
  active.pending = 0
  void window.amarVoice.invoke('audio-frame', { id: active.id, pcm }).catch(() => {})
}
function appendSamples(active, samples, pcm) {
  const decision = active.endpoint.update(samples, 16000)
  active.chunks.push(pcm)
  active.length += pcm.length
  if (active.fast) {
    active.pending += pcm.length
    if (!active.endpoint.started && !active.endpoint.voiced && active.pending >= 8000) {
      active.sent = active.chunks.length - 1
      active.pending = pcm.length
    }
    if (active.endpoint.started && active.pending >= 1600) streamSamples(active)
  }
  let peak = 0
  for (let i = 0; i < samples.length; i += 8) peak = Math.max(peak, Math.abs(samples[i]))
  document.body.style.setProperty('--voice-scale', String(1 + Math.min(.19, peak * .7)))
  if (decision) finishCapture(decision)
  else if (active.greetOnSilence && !active.endpoint.started && !active.endpoint.voiced && active.endpoint.elapsed >= 1.8) finishCapture('greet')
}
window.amarVoice?.onAudio?.((id, frame) => {
  if (capture?.id !== id || !capture.native) return
  for (let i = 0; i < frame.length && capture?.id === id; i += 320) {
    const pcm = frame.subarray(i, i + 320)
    appendSamples(capture, Float32Array.from(pcm, n => n / 32768), pcm)
  }
})
async function startCapture(id, shortAnswer, native = false, greetOnSilence = false, fast = false) {
  releaseCapture()
  const active = { id, native, fast, sent: 0, pending: 0, greetOnSilence, chunks: [], length: 0, endpoint: new VoiceEndpoint(shortAnswer, fast) }
  capture = active
  try {
    if (native) {
      await window.amarVoice.invoke('wake-stream', id)
      if (capture === active) document.getElementById('status').textContent = 'Listening'
      return
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false })
    if (capture !== active) { stream.getTracks().forEach(track => track.stop()); return }
    active.stream = stream
    stream.getAudioTracks()[0].onended = () => { if (capture === active) finishCapture('microphone') }
    const ctx = active.ctx = new AudioContext({ sampleRate: 16000 })
    const input = ctx.createMediaStreamSource(stream)
    const processor = active.processor = ctx.createScriptProcessor(1024, 1, 1)
    processor.onaudioprocess = event => {
      if (capture !== active) return
      const samples = event.inputBuffer.getChannelData(0)
      appendSamples(active, samples, Int16Array.from(samples, n => Math.max(-32768, Math.min(32767, Math.round(n * 32768)))))
    }
    input.connect(processor)
    processor.connect(ctx.destination) // Its silent output keeps the capture graph running.
    await ctx.resume()
    if (capture === active) document.getElementById('status').textContent = 'Listening'
  } catch { if (capture === active) finishCapture('microphone') }
}
window.addEventListener('pagehide', releaseCapture)
