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

const apps = { chrome: 'chrome', 'google chrome': 'chrome', crome: 'chrome', edge: 'edge', 'microsoft edge': 'edge', whatsapp: 'whatsapp', notepad: 'notepad', calculator: 'calculator', 'file explorer': 'explorer' }
const sites = [
  [/^insta(?:gram)?$/, 'Instagram', 'https://www.instagram.com/'],
  [/^(?:insta(?:gram)? )?reels(?: (?:on|in|from) insta(?:gram)?)?$/, 'Instagram Reels', 'https://www.instagram.com/reels/'],
  [/^you ?tube$/, 'YouTube', 'https://www.youtube.com/'],
  [/^(?:you ?tube )?shorts(?: (?:on|in|from) you ?tube)?$/, 'YouTube Shorts', 'https://www.youtube.com/shorts/'],
  [/^gmail$/, 'Gmail', 'https://mail.google.com/'],
  [/^google$/, 'Google', 'https://www.google.com/'],
  [/^facebook$/, 'Facebook', 'https://www.facebook.com/'],
  [/^(?:twitter|x)$/, 'X', 'https://x.com/'],
  [/^linked ?in$/, 'LinkedIn', 'https://www.linkedin.com/'],
  [/^git ?hub$/, 'GitHub', 'https://github.com/'],
  [/^netflix$/, 'Netflix', 'https://www.netflix.com/'],
]
const isBrowser = app => app === 'chrome' || app === 'edge'

// Recognize plain "open ..." commands so they run at once, without a model turn.
// Every part must be understood; anything else returns null and goes to the assistant.
export function openIntent(text) {
  const clean = text.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/^(?:hey )?amartya[, ]+/, '').replace(/^(?:can|could|would) you\s+/, '')
  let app = null, site = null, browserNamed = false
  const search = (query, where) => {
    const youtube = /^you/.test(where)
    return [null, `a ${youtube ? 'YouTube' : 'Google'} search for ${query}`, (youtube ? 'https://www.youtube.com/results?search_query=' : 'https://www.google.com/search?q=') + encodeURIComponent(query)]
  }
  for (const part of clean.split(/\s*(?:,|\b(?:and|then)\b)\s*/).filter(Boolean)) {
    const query = /^(?:please\s+)?search\s+(?:(you ?tube|google)\s+)?(?:for\s+)?(.+?)(?:\s+(?:on|in)\s+(you ?tube|google))?(?:\s+(?:for me|please))*$/.exec(part)
    if (query) {
      const where = query[1] || query[3] || ({ YouTube: 'youtube', Google: 'google' })[site?.[1]]
      if (!where || (app && !isBrowser(app)) || /^(?:it|this|that|there|here)$/.test(query[2]) || /\b(?:in|on|with)\s+(?:that|it|there|chrome|edge)$/.test(query[2])) return null
      const found = search(query[2], where)
      if (site && !found[2].startsWith(site[2])) return null
      site = found
      continue
    }
    const match = /^(?:please\s+)?(open|launch|start|go to|visit|watch|play|scroll|show me)\s+(?:(?:the|some|my)\s+)?(.+?)(?:\s+(browser|app|website))?(?:\s+(?:in|on)\s+(?:that|it|there|(google chrome|chrome|crome|microsoft edge|edge)))?(?:\s+(?:for me|please))*$/.exec(part)
    if (!match) return null
    const [, verb, target, kind, within] = match
    const named = Object.hasOwn(apps, target) ? apps[target] : null
    const browser = within ? apps[within] : isBrowser(named) ? named : null
    if (browser && app && app !== browser) return null
    if (named) {
      if (within || site || (app && app !== named) || !/^(?:open|launch|start)$/.test(verb)) return null
      app = named
    } else {
      const found = sites.find(([pattern]) => pattern.test(target))
      if (!found || kind === 'app' || (app && !isBrowser(app))) return null
      if (/^(?:watch|play|scroll|show me)$/.test(verb) && !/Reels|Shorts/.test(found[1])) return null
      if (site && !found[2].startsWith(site[2])) return null // Two different sites.
      site = found
    }
    if (browser) { app = browser; browserNamed = true }
  }
  if (!app && !site) return null
  return { app: app || 'chrome', ...(site ? { url: site[2], label: site[1], browserNamed } : {}) }
}

// Short follow-ups that need no model. `on` must match the screen, or the assistant handles it.
export function quickIntent(text) {
  const clean = text.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/^(?:hey )?amartya[, ]+/, '').replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/, '').replace(/\s+please$/, '')
  const key = (keys, on, reply) => ({ steps: [{ action: 'hotkey', keys }], on, reply })
  const page = path => new RegExp(`^(?:\\[[^\\]]+\\] )?\\S+ doc .*val="https://www\\.${path}`, 'im')
  const feed = page('(?:instagram\\.com/reels?/|youtube\\.com/shorts/)'), video = page('youtube\\.com/watch')
  const scroll = /^scroll (down|up)(?: a (?:bit|little))?$/.exec(clean)
  if (scroll) return { steps: [{ action: 'scroll', direction: scroll[1], amount: / a /.test(clean) ? 3 : 6 }], on: /^WIN: /, reply: `Scrolled ${scroll[1]}.` }
  if (/^(?:play |show |go to )?(?:the )?next (?:reel|short|one)$/.test(clean)) return key('down', feed, 'Next one.')
  if (/^(?:play |show |go to )?(?:the )?previous (?:reel|short|one)$/.test(clean)) return key('up', feed, 'Previous one.')
  if (/^(?:pause|resume|unpause)(?: (?:the |this )?(?:video|song|music))?$/.test(clean)) return key('k', video, 'Done.')
  if (/^(?:(?:make it|go|open|play) )?full ?screen$/.test(clean)) return key('f', video, 'Done.')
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
