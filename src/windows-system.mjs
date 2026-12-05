import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { opendir, realpath } from 'node:fs/promises'
import { join, win32 } from 'node:path'

const execute = promisify(execFile)

export function powerIntent(text) {
  const match = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(shut\s*down|power off|restart|reboot)(?:\s+(?:(?:my|the|this)\s+)?(?:pc|computer|laptop|system|windows))?(?:\s+(?:now|please))?[.!?]*$/i.exec(text.trim())
  if (match) return /^(restart|reboot)$/i.test(match[1]) ? 'restart' : 'shutdown'
  return null
}

export async function runPower(action, run = execute) {
  if (!['shutdown', 'restart'].includes(action)) throw new Error('Unknown power action.')
  await run(join(process.env.SystemRoot, 'System32', 'shutdown.exe'), [action === 'restart' ? '/r' : '/s', '/t', '0'], { windowsHide: true })
}

export async function listFolder(path, offset = 0) {
  if (typeof path !== 'string' || !/^[A-Z]:[\\/]/i.test(path) || /[\x00-\x1f:*?"<>|]/.test(path.slice(2))) throw new Error('Choose an absolute local drive path.')
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Use a nonnegative offset.')
  const resolved = await realpath(win32.normalize(path))
  if (!/^[A-Z]:[\\/]/i.test(resolved)) throw new Error('Choose a local folder.')
  const entries = []
  let index = 0
  for await (const item of await opendir(resolved)) {
    if (index++ < offset) continue
    if (entries.length === 60) return { path: resolved, entries, nextOffset: offset + entries.length }
    entries.push({ name: item.name, kind: item.isSymbolicLink() ? 'link' : item.isDirectory() ? 'folder' : 'file' })
  }
  return { path: resolved, entries, nextOffset: null }
}
