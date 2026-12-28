import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { providerNames } from './providers.mjs'
import { journalEntries, localDay, periodKey, summary } from './journal.mjs'

export class Store {
  constructor(dir) {
    mkdirSync(dir, { recursive: true })
    this.path = join(dir, 'state.json')
    this.state = { settings: { speak: true, browser: false, wakeWord: true, model: '' }, threads: [], memory: '' }
    if (existsSync(this.path)) {
      // Keep corrupt data intact and report it, rather than silently overwriting history.
      const saved = JSON.parse(readFileSync(this.path, 'utf8'))
      this.state = { ...this.state, ...saved, settings: { ...this.state.settings, ...saved.settings } }
    }
    for (const t of this.state.threads) {
      t.provider ??= t.codexId?.startsWith('claude:') ? 'claude' : t.codexId || t.messages?.length ? 'chatgpt' : null
      if (['running', 'starting', 'waiting'].includes(t.status)) {
        t.status = 'interrupted'
        const request = t.messages?.findLast(m => m.role === 'user')
        if (request && !request.outcome) request.outcome = 'interrupted'
      }
      t.turnId = null
    }
    this.state.settings.providerModels ||= { chatgpt: this.state.settings.model || '' }
    this.summaryPath = join(dir, 'activity-summaries.json')
    this.archiveClosedPeriods()
  }
  archiveClosedPeriods(now = Date.now(), force = false) {
    const today = localDay(now)
    if (!force && this.archiveDay === today) return
    const reports = {}
    for (const provider of Object.keys(providerNames)) {
      const entries = journalEntries(this.state.threads, provider)
      reports[provider] = {}
      for (const period of ['day', 'week', 'month', 'year']) {
        const current = periodKey(today, period), groups = new Map()
        for (const entry of entries) {
          const key = periodKey(localDay(entry.at), period)
          if (key >= current) continue
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key).push(entry)
        }
        reports[provider][period] = Object.fromEntries([...groups].map(([key, tasks]) => {
          const { counts, highlights } = summary(tasks, period, localDay(tasks[0].at))
          return [key, { counts, highlights }]
        }))
      }
    }
    writeFileSync(this.summaryPath + '.tmp', JSON.stringify(reports), { mode: 0o600 })
    renameSync(this.summaryPath + '.tmp', this.summaryPath)
    this.archiveDay = today
  }
  save() {
    const temp = this.path + '.tmp'
    writeFileSync(temp, JSON.stringify(this.state, null, 2), { mode: 0o600 })
    renameSync(temp, this.path)
  }
}
