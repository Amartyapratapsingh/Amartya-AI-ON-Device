import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// First start on a new laptop: install packages and build the Windows helper.
function setup(missing, message, command, help) {
  if (existsSync(resolve(root, missing))) return
  console.log(message)
  if (spawnSync(command, { cwd: root, shell: true, stdio: 'inherit' }).status !== 0) { console.error(help); process.exit(1) }
}
setup('node_modules/electron', 'Installing packages (first start only)...', 'npm install', 'Could not install packages. Check your internet connection and try again.')
if (process.platform === 'win32') setup('native/bin/WindowsBridge.exe', 'Building the Windows helper (first start only)...', 'npm run build:native', 'Could not build the Windows helper. Install the .NET 10 SDK from https://dotnet.microsoft.com/download and try again.')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(require('electron'), [root], { cwd: root, env, windowsHide: true, stdio: 'inherit' })
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 0 })
