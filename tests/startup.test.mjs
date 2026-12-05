import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'

test('a second instance quits without loading a window or registering startup handlers', () => {
  const require = createRequire(new URL('../app/main.cjs', import.meta.url))
  let quitCalls = 0
  const app = {
    setName() {}, setPath() {}, getPath: () => '.', requestSingleInstanceLock: () => false,
    quit() { quitCalls++ },
  }
  const load = id => id === 'electron' ? { app } : id === './voice-overlay.cjs' ? { VoiceOverlay: class {} } : require(id)
  const source = fs.readFileSync(new URL('../app/main.cjs', import.meta.url), 'utf8')
  vm.runInNewContext('(function(){' + source + '\n})()', { require: load, process: { env: {} }, __dirname: '.' })
  assert.equal(quitCalls, 1)
})
