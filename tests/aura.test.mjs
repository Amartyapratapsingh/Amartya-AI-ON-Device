import vm from 'node:vm'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

test('aura stays continuously visible across review, work, waiting and completion without repeated show calls', () => {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync('app/voice-overlay.cjs', 'utf8'), {
    module, require: id => id === 'electron' ? {} : path,
    __dirname: path.resolve('app'), setInterval: () => 1, clearInterval: () => {},
  })
  const overlay = new module.exports.VoiceOverlay()
  let visible = false, shows = 0, destroyed = false
  const aura = { webContents: { send() {} }, isVisible: () => visible, showInactive() { visible = true; shows++ }, destroy() { visible = false; destroyed = true } }
  let bounds = { width: 520, height: 290 }
  overlay.panel = { webContents: { send() {} }, isDestroyed: () => false, getBounds: () => bounds, setBounds: b => { bounds = b }, destroy() {} }
  overlay.area = { x: 0, y: 0, width: 1920, height: 1080 }
  overlay.auras = [aura]
  for (const state of [{ recording: true }, { recording: false }, { busy: true }, { busy: true }, { waiting: true }, { waiting: false }, { busy: false }]) {
    overlay.state(state)
    assert.equal(visible, true)
  }
  assert.equal(shows, 1)
  overlay.close()
  assert.equal(destroyed, true)
  assert.equal(overlay.pointerTimer, null)
})

test('summoning from another virtual desktop restores the draft on the cursor monitor', async () => {
  const module = { exports: {} }
  const area = { x: 1920, y: 0, width: 1920, height: 1080 }
  const screen = { getCursorScreenPoint: () => ({ x: 2000, y: 400 }), getDisplayNearestPoint: () => ({ workArea: area }) }
  vm.runInNewContext(fs.readFileSync('app/voice-overlay.cjs', 'utf8'), {
    module, require: id => id === 'electron' ? { screen } : id === './current-desktop.cjs' ? { onCurrentDesktop: async () => false } : path,
    __dirname: path.resolve('app'), clearInterval() {},
  })
  const overlay = new module.exports.VoiceOverlay()
  let destroyed = false, focused = false, position, restored
  overlay.panel = { webContents: { executeJavaScript: async () => 'my draft' }, destroy() { destroyed = true } }
  overlay.create = async () => {
    overlay.panel = { isDestroyed: () => false, getBounds: () => ({ x: 700, y: 774, width: 520, height: 290 }),
      setBounds(b) { position = b }, show() {}, focus() { focused = true },
      webContents: { send() {}, executeJavaScript: async script => { if (script.includes('.value =')) restored = script } } }
  }
  await overlay.open()
  assert.ok(destroyed && focused)
  assert.equal(position.x + position.width / 2, area.x + area.width / 2)
  assert.match(restored, /my draft/)
})
