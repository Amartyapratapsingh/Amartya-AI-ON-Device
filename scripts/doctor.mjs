import { resolve, join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { CodexClient } from '../src/codex.mjs'
const root = resolve('.')
const dataDir = join(root, '.local')
mkdirSync(dataDir, { recursive: true })
console.log(`Platform: ${process.platform} ${process.arch}; Node ${process.version}`)
const native = join(root, 'native/bin/WindowsBridge.exe')
if (existsSync(native)) {
  const check = spawnSync(native, ['--self-test'], { encoding: 'utf8', windowsHide: true })
  console.log(`Native helper self-test (does not control desktop): ${check.stdout?.trim() || check.error?.message || check.stderr}`)
  if (check.status !== 0) process.exitCode = 1
} else { console.log('Native helper: missing; run npm run build:native'); process.exitCode = 1 }
const client = new CodexClient({ root, dataDir })
client.on('request', message => client.send({ id: message.id, error: { code: -32601, message: 'Doctor does not execute tools.' } }))
try {
  await client.start()
  console.log('Codex app-server: initialize succeeded')
  const result = await client.request('account/read', { refreshToken: false })
  console.log(`Authentication: ${result.account?.type === 'chatgpt' ? 'existing ChatGPT sign-in detected' : 'no shared ChatGPT sign-in found'}`)
  // Account/read exposes metadata only. Never print authentication files or raw responses.
} catch (e) { console.error(e.message); process.exitCode = 1 }
finally { client.stop() }
