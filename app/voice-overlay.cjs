const { BrowserWindow, screen } = require('electron')
const path = require('node:path')
class VoiceOverlay {
  constructor() { this.auras = []; this.panel = null; this.current = {}; this.pointerTimer = null; this.creating = null }
  async create() {
    const loading = []
    for (const display of screen.getAllDisplays()) {
      const aura = new BrowserWindow({ ...display.bounds, frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, show: false, hasShadow: false, alwaysOnTop: true, webPreferences: { preload: path.join(__dirname, 'aura-preload.cjs'), sandbox: true, contextIsolation: true } })
      aura.setIgnoreMouseEvents(true)
      aura.setAlwaysOnTop(true, 'screen-saver')
      aura.setContentProtection(true)
      loading.push(aura.loadFile(path.join(__dirname, 'voice.html'), { query: { aura: '1' } }))
      this.auras.push(aura)
    }
    this.area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width = Math.min(430, this.area.width - 24), height = Math.min(148, this.area.height - 24)
    this.panel = new BrowserWindow({ x: Math.round(this.area.x + (this.area.width - width) / 2), y: this.area.y + this.area.height - height - 16, width, height, frame: false, transparent: true, resizable: false, skipTaskbar: true, show: false, alwaysOnTop: true, webPreferences: { preload: path.join(__dirname, 'voice-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } })
    this.panel.setAlwaysOnTop(true, 'screen-saver')
    this.panel.setContentProtection(true)
    this.panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.panel.webContents.on('will-navigate', event => event.preventDefault())
    loading.push(this.panel.loadFile(path.join(__dirname, 'voice.html')))
    await Promise.all(loading)
  }
  async open({ focus = true } = {}) {
    let draft
    if (this.panel && !this.creating && !await require('./current-desktop.cjs').onCurrentDesktop(this.panel)) {
      // A new top-level window is assigned to the user's current virtual desktop.
      draft = await this.panel.webContents.executeJavaScript("document.getElementById('transcript').value")
      const state = this.current
      this.close()
      this.current = state
    }
    if (!this.panel || this.creating || this.panel.isDestroyed()) {
      if (!this.creating) this.creating = this.create().finally(() => { this.creating = null })
      await this.creating
    }
    this.area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    this.state(this.current)
    if (focus) {
      this.panel.show(); this.panel.focus()
      if (draft) await this.panel.webContents.executeJavaScript("document.getElementById('transcript').value = " + JSON.stringify(draft))
      await this.panel.webContents.executeJavaScript("document.getElementById('transcript').focus()")
    } else {
      this.panel.showInactive()
      if (draft) await this.panel.webContents.executeJavaScript("document.getElementById('transcript').value = " + JSON.stringify(draft))
    }
  }
  state(value) {
    this.current = { ...this.current, ...value }
    if (!this.panel || this.panel.isDestroyed()) return
    this.fit(this.contentHeight || 148)
    this.panel.webContents.send('voice-state', this.current)
    for (const aura of this.auras) {
      aura.webContents.send('voice-state', this.current)
      if (!aura.isVisible()) aura.showInactive()
    }
    if (this.current.busy && !this.current.waiting && !this.pointerTimer) this.pointerTimer = setInterval(() => this.pointer(screen.getCursorScreenPoint()), 33)
    if ((!this.current.busy || this.current.waiting) && this.pointerTimer) { clearInterval(this.pointerTimer); this.pointerTimer = null }
  }
  fit(contentHeight) {
    if (!Number.isFinite(contentHeight) || !this.panel || this.panel.isDestroyed()) return
    this.contentHeight = Math.min(350, Math.max(54, Math.ceil(contentHeight)))
    const height = Math.min(this.contentHeight, this.area.height - 24)
    const width = Math.min(430, this.area.width - 24)
    const previous = this.panel.getBounds()
    const x = Math.round(this.area.x + (this.area.width - width) / 2)
    const y = this.area.y + this.area.height - height - 16
    if (previous.x !== x || previous.y !== y || previous.width !== width || previous.height !== height) this.panel.setBounds({ x, y, width, height })
  }
  pointer(point) {
    for (const aura of this.auras) {
      const b = aura.getBounds()
      const visible = point.x >= b.x && point.x < b.x + b.width && point.y >= b.y && point.y < b.y + b.height
      aura.webContents.send('aura-pointer', { visible, x: point.x - b.x, y: point.y - b.y })
    }
  }
  owns(event) { return this.panel && event.sender === this.panel.webContents && event.senderFrame === this.panel.webContents.mainFrame }
  close() {
    clearInterval(this.pointerTimer); this.pointerTimer = null
    this.auras.forEach(w => w.destroy()); this.auras = []; this.panel?.destroy(); this.panel = null; this.current = {}
  }
}
module.exports = { VoiceOverlay }
