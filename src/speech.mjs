import { spawn } from 'node:child_process'
import { join } from 'node:path'
export class Speech {
  constructor(root, cloud) { this.root = root; this.cloud = cloud; this.queue = []; this.child = null }
  say(text) {
    if (typeof text !== 'string' || !text.trim()) return
    let reply = text.replace(/https?:\/\/\S+/g, 'link').slice(0, 4000).trim()
    while (this.cloud?.enabled() && reply.length > 1200) {
      const space = reply.lastIndexOf(' ', 1200)
      const end = space > 0 ? space : 1200
      this.queue.push(reply.slice(0,end))
      reply = reply.slice(end).trimStart()
    }
    if (reply) this.queue.push(reply)
    this.next()
  }
  next() {
    if (this.child || !this.queue.length) return
    const text = this.queue.shift()
    if (this.cloud?.enabled()) {
      const controller = new AbortController()
      this.child = {kill:()=>controller.abort()}
      this.cloud.speak(text,controller.signal).then(()=>{
        if (!controller.signal.aborted) { this.child = null; this.next() }
      }).catch(()=>{
        if (!controller.signal.aborted) { this.cloud.notice(); this.local(text) }
      })
      return
    }
    this.local(text)
  }
  local(text) {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(this.root, 'scripts', 'speak.ps1')], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    this.child = child
    child.stdin.on('error', () => {})
    child.stdin.end(text, 'utf8')
    const done = () => { if (this.child === child) { this.child = null; this.next() } }
    child.once('error', done)
    child.once('close', code => {
      if (this.child === child && code === 3) this.cloud?.localUnavailable?.()
      done()
    })
  }
  stop() { this.queue = []; const child = this.child; this.child = null; child?.kill() }
}
