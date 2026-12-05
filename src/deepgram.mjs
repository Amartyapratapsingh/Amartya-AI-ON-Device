import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export class DeepgramVoice {
  constructor(dir, storage, request = fetch) {
    this.file = join(dir, 'speech-key.bin')
    this.storage = storage
    this.request = request
    this.revision = 0
    this.restore()
  }
  restore() {
    this.key = ''
    this.loadError = false
    try { this.key = this.storage.decryptString(readFileSync(this.file)) }
    catch (error) { this.loadError = error.code !== 'ENOENT' }
  }
  status(useLocal = false) {
    if (this.loadError) this.restore()
    return { connected: !!this.key, loadError: this.loadError, useLocal }
  }
  async connect(value) {
    const key = String(value || '').trim()
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(key)) throw new Error('Enter a valid Deepgram API key.')
    if (!this.storage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.')
    const revision = ++this.revision
    const sample = await this.synthesize('Voice connected.', undefined, key)
    const transcript = await this.transcribe(sample, undefined, key)
    if (!transcript.trim()) throw new Error('The voice test returned an empty transcript.')
    if (revision !== this.revision) throw new Error('The saved voice settings have changed.')
    writeFileSync(this.file + '.tmp', this.storage.encryptString(key), {mode:0o600, flush:true})
    renameSync(this.file + '.tmp', this.file)
    this.key = key
    this.loadError = false
  }
  disconnect() {
    this.revision++
    rmSync(this.file, {force:true})
    this.key = ''
    this.loadError = false
  }
  async post(endpoint, type, body, signal, key) {
    const timeout = AbortSignal.timeout(18000)
    const res = await this.request('https://api.deepgram.com/v1/' + endpoint, {
      method:'POST', redirect:'error', signal:signal ? AbortSignal.any([timeout,signal]) : timeout,
      headers:{Authorization:'Token ' + key, 'Content-Type':type}, body,
    })
    if (!res.ok) { await res.body?.cancel(); throw new Error('Deepgram returned HTTP ' + res.status + '. Check the key, permissions, and account balance.') }
    return res
  }
  async transcribe(pcm, signal, key = this.key) {
    if (!(pcm instanceof Int16Array) || !pcm.length || pcm.length > 16000 * 91) throw new Error('Invalid recording.')
    const body = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const res = await this.post('listen?model=nova-3&language=en&smart_format=true&encoding=linear16&sample_rate=16000&channels=1','application/octet-stream',body,signal,key)
    const words = (await res.json()).results?.channels?.[0]?.alternatives?.[0]?.transcript
    if (typeof words !== 'string') throw new Error('Deepgram returned an invalid transcript.')
    return words.trim()
  }
  async synthesize(text, signal, key = this.key) {
    const res = await this.post('speak?model=aura-2-orion-en&encoding=linear16&sample_rate=16000&container=none','application/json',JSON.stringify({text}),signal,key)
    const audio = await res.arrayBuffer()
    if (!audio.byteLength || audio.byteLength % 2) throw new Error('Deepgram returned invalid audio.')
    return new Int16Array(audio)
  }
}
