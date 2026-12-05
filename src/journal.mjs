export function localDay(value = Date.now()) {
  const date = new Date(value)
  return [date.getFullYear(), ...[date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0'))].join('-')
}

export function periodKey(day, period) {
  if (period === 'day') return day
  if (period === 'year') return day.slice(0, 4)
  if (period === 'month') return day.slice(0, 7)
  if (period !== 'week') throw new Error('Unknown activity period.')
  const monday = new Date(day + 'T12:00:00')
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  return localDay(monday)
}

// Each entry is anchored to the request date, even if its result arrives after midnight.
export function journalEntries(threads, provider) {
  const entries = []
  for (const t of threads) {
    if ((t.provider || 'chatgpt') !== provider) continue
    let entry
    for (const m of t.messages || []) {
      if (m.role === 'user') {
        entry = { at: m.at || t.createdAt, request: m.text, outcome: '', status: m.outcome || 'unconfirmed', id: m.id, artifacts: m.artifacts || [] }
        entries.push(entry)
      } else if (entry && ['assistant', 'error'].includes(m.role)) {
        entry.outcome = m.text
        if (m.role === 'error' && entry.status === 'unconfirmed') entry.status = 'failed'
      }
    }
    if (entry && entry.status === 'unconfirmed') entry.status = t.status
  }
  return entries.sort((a, b) => a.at - b.at)
}

export function summary(entries, period, day) {
  const key = periodKey(day, period)
  const tasks = entries.filter(e => periodKey(localDay(e.at), period) === key)
  const counts = {}
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
  const highlights = []
  const candidates = tasks.filter(e => e.outcome || e.artifacts.length)
  const limit = Math.min(5, candidates.length)
  for (let i = 0; i < limit; i++) {
    const e = candidates[Math.round(i * (candidates.length - 1) / Math.max(1, limit - 1))]
    highlights.push({ day: localDay(e.at), request: e.request.slice(0, 130), result: e.outcome.slice(0, 230), status: e.status, artifacts: e.artifacts })
  }
  return { period, key, counts, highlights, tasks: tasks.map(({ at, request, outcome, status, artifacts }) => ({ at, request, outcome, status, artifacts })) }
}

export function recall(entries, query, now = Date.now()) {
  const words = new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])
  const today = localDay(now)
  // Rank actual results first for references such as "open that location".
  const wantsLocation = /\b(location|folder|where|download|file|saved|video)s?\b/i.test(query)
  const ranked = entries.map((e, i) => {
    const body = (e.request + ' ' + e.outcome + ' ' + e.artifacts.join(' ')).toLowerCase()
    let score = [...words].filter(w => body.includes(w)).length * 2
    if (wantsLocation && (e.artifacts.length || /(?:[a-z]:[\\/]|\\\\[\w.-]+\\)/i.test(e.outcome))) score += 6
    if (today === localDay(e.at)) score += 3
    return { e, i, score }
  }).filter(r => r.score).sort((a, b) => b.score - a.score || b.i - a.i).slice(0, 12)
  return ranked.map(({ e }) => ({ date: localDay(e.at), request: e.request.slice(0, 450), status: e.status, locations: e.artifacts.slice(-12),
    // Keep both ends. Providers commonly put the destination at the end of a final reply.
    result: e.outcome.length > 1100 ? e.outcome.slice(0, 450) + ' … ' + e.outcome.slice(-650) : e.outcome }))
}
