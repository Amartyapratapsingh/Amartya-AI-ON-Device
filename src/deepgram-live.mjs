const endpoint = 'wss://api.deepgram.com/v1/listen?model=nova-3&language=en&punctuate=true&encoding=linear16&sample_rate=16000&channels=1'

// One socket per spoken request. Null asks the caller to retry the complete recording.
export class LiveTranscript {
  constructor(key, Socket = WebSocket) {
    this.queue = []
    this.words = []
    this.result = new Promise(resolve => { this.resolve = resolve })
    this.socket = new Socket(endpoint, ['token', key])
    this.timer = setTimeout(() => this.close(), 5000)
    this.socket.onopen = () => {
      if (this.done) return
      if (!this.finishing) clearTimeout(this.timer)
      for (const frame of this.queue) this.socket.send(frame)
      this.queue.length = 0
      if (this.finishing) this.drain()
    }
    this.socket.onmessage = event => {
      if (this.done) return
      try {
        const msg = JSON.parse(event.data)
        if (msg.type === 'Results' && msg.is_final) {
          const words = msg.channel?.alternatives?.[0]?.transcript
          if (words) this.words.push(words)
        }
        if (msg.type === 'Metadata' && this.finishing) this.close(this.words.join(' '))
        if (msg.type === 'Error') this.close()
      } catch { this.close() }
    }
    this.socket.onerror = () => this.close()
    this.socket.onclose = event => this.close(this.finishing && event.code === 1000 ? this.words.join(' ') : null)
  }
  write(frame) {
    if (this.done || this.finishing) return
    if (this.socket.readyState === 1) this.socket.send(frame)
    else this.queue.push(frame)
  }
  drain() {
    this.socket.send(JSON.stringify({type:'CloseStream'}))
  }
  finish() {
    if (!this.done && !this.finishing) {
      this.finishing = true
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.close(), 2500)
      if (this.socket.readyState === 1) this.drain()
    }
    return this.result
  }
  close(value = null) {
    if (this.done) return
    this.done = true
    clearTimeout(this.timer)
    this.queue.length = 0
    this.resolve(value)
    if (this.socket.readyState < 2) this.socket.close()
  }
}
