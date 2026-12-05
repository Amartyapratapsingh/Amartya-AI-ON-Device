import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

export async function transcribeVoice(pcm, signal) {
  const executable = findHandy()
  if (!executable) throw new Error('Install Handy and select a downloaded speech model.')
  if (!(pcm instanceof Int16Array) || !pcm.length || pcm.length > 16000 * 91) throw new Error('Invalid voice recording.')
  const wav = Buffer.alloc(44 + pcm.byteLength)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(pcm.byteLength, 40)
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(wav, 44)
  const dir = await mkdtemp(join(tmpdir(), 'amartya-voice-'))
  const file = join(dir, 'command.wav')
  try {
    await writeFile(file, wav)
    const { stdout } = await promisify(execFile)(executable, ['--transcribe-file', file, '--json'], { windowsHide: true, signal, timeout: 180000 })
    const line = stdout.trim().split(/\r?\n/).reverse().find(row => row.trimStart().startsWith('{'))
    const text = JSON.parse(line).text
    return typeof text === 'string' ? text.trim() : ''
  } catch (err) {
    if (signal?.aborted) throw err
    throw new Error('Handy could not transcribe the recording. Check its selected offline model or type your command.')
  } finally { await rm(dir, { recursive: true, force: true }) }
}

export function controlHandy(action, { executable = findHandy(), spawnProcess = spawn } = {}) {
  const flags = { toggle: '--toggle-transcription', cancel: '--cancel' }
  if (!flags[action]) return Promise.reject(new Error('Unknown Handy action.'))
  if (!executable) return Promise.reject(new Error('Handy is not installed in a supported location.'))
  return new Promise((resolve, reject) => {
    const child = spawnProcess(executable, ['--start-hidden', flags[action]], { windowsHide: true, detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

// Detect the installed companion without reading its recordings or settings.
export function findHandy(env = process.env, exists = existsSync) {
  const candidates = [
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Handy', 'Handy.exe'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Handy', 'Handy.exe'),
    env.ProgramFiles && join(env.ProgramFiles, 'Handy', 'Handy.exe'),
    env['ProgramFiles(x86)'] && join(env['ProgramFiles(x86)'], 'Handy', 'Handy.exe'),
  ]
  return candidates.find(file => file && exists(file)) || null
}
