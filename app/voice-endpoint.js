// Durations are measured in captured audio, independent of display refresh rate.
class VoiceEndpoint {
  constructor(shortAnswer = false, fast = false) {
    this.elapsed = 0
    this.voiced = 0
    this.lastVoice = 0
    this.started = false
    this.noise = 0.002
    this.delay = fast ? (shortAnswer ? 0.5 : 0.85) : (shortAnswer ? 0.95 : 1.5)
    this.firstVoice = 0
  }
  update(samples, rate) {
    let energy = 0
    for (const value of samples) energy += value * value
    const rms = Math.sqrt(energy / samples.length)
    const duration = samples.length / rate
    this.elapsed += duration
    if (rms >= Math.max(0.007, this.noise * 3)) {
      const gap = this.elapsed - duration - this.lastVoice
      if (this.started && gap >= 0.55) this.delay = Math.max(this.delay, Math.min(2.4, gap + 0.8))
      if (!this.started && !this.voiced) this.firstVoice = this.elapsed - duration
      this.voiced += duration
      this.lastVoice = this.elapsed
      if (this.voiced >= 0.09) this.started = true
    } else {
      this.voiced = 0
      this.noise = this.noise * 0.95 + rms * 0.05
    }
    if (this.started && this.elapsed - this.lastVoice >= this.delay) return 'finish'
    if (!this.started && this.elapsed >= 12) return 'empty'
    if (this.elapsed >= 90) return 'limit'
  }
}
globalThis.VoiceEndpoint = VoiceEndpoint
