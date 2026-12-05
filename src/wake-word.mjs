import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

export class WakeWord extends EventEmitter {
  constructor(root, spawnProcess = spawn) {
    super(); this.root = root; this.spawnProcess = spawnProcess; this.child = null
    this.status = 'paused'; this.failed = false; this.triggered = false; this.stopping = null
    this.retryAt = 0; this.failures = 0
    this.backlog = []; this.samples = 0; this.sink = null
  }
  setStatus(status) { if (status !== this.status) { this.status = status; this.emit('status', status) } }
  start() {
    if (this.child || this.stopping || (this.failed && Date.now() < this.retryAt)) return
    this.failed = false
    this.triggered = false; this.setStatus('starting')
    const child = this.spawnProcess(join(this.root, 'assets', 'wake', 'WakeMicrophone.exe'), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    this.child = child
    const lines = createInterface({ input: child.stdout })
    const timeout = setTimeout(() => { if (this.child === child && this.status === 'starting') this.fail() }, 15000)
    lines.on('line', value => {
      const line = value.replace(/^\uFEFF/, '').trim()
      if (line === 'released') child.emit('microphone-released')
      if (this.child !== child) return
      if (line === 'ready') { clearTimeout(timeout); this.failures = 0; this.setStatus('listening') }
      if (line === 'error') this.fail()
      if (line === 'wake' && this.status === 'listening' && !this.triggered) { this.triggered = true; this.emit('wake') }
      if (this.triggered && line.startsWith('pcm:')) {
        const bytes = Buffer.from(line.slice(4), 'base64')
        const frame = Int16Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2))
        if (this.sink) this.sink(frame)
        else if ((this.samples += frame.length) <= 16000 * 91) this.backlog.push(frame)
        else this.fail()
      }
    })
    child.stdin.on('error', () => {})
    child.once('error', () => { if (this.child === child) this.fail() })
    child.once('close', () => {
      clearTimeout(timeout); lines.close()
      if (this.child === child) { this.child = null; this.fail() }
    })
  }
  fail() {
    this.failed = true
    this.retryAt = Date.now() + Math.min(60000, 2000 * 2 ** Math.min(this.failures++, 5))
    void this.stop(); this.setStatus('error')
  }
  reset() { this.failed = false; this.failures = 0; this.retryAt = 0 }
  streamTo(sink) {
    if (!this.child || !this.triggered) throw new Error('The wake microphone disconnected.')
    this.sink = sink
    for (const frame of this.backlog) sink(frame)
    this.backlog = []; this.samples = 0
  }
  stop() {
    this.sink = null; this.backlog = []; this.samples = 0
    if (this.stopping) return this.stopping
    const child = this.child; this.child = null
    if (!this.failed) this.setStatus('paused')
    if (!child) return Promise.resolve()
    this.stopping = new Promise(resolve => {
      const timer = setTimeout(() => child.kill(), 1000)
      const fallback = setTimeout(resolve, 2000)
      child.once('microphone-released', resolve)
      child.once('close', () => { clearTimeout(timer); clearTimeout(fallback); resolve() })
      child.stdin.end()
    }).finally(() => { this.stopping = null })
    return this.stopping
  }
}
