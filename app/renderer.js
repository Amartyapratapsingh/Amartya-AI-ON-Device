const $ = id => document.getElementById(id)
const api = window.personalAI
let state = { threads: [], settings: {}, models: [], approvals: [] }, selected = null, sending = false
let deferredProvider = false
const invoke = async (action, payload) => {
  if (!api) { notice('Visual preview only. Start the desktop app with npm start to connect ChatGPT.'); return }
  try { return await api.invoke(action, payload) } catch (e) { notice(e.message.replace(/^Error invoking remote method '[^']+': Error: /, '')); throw e }
}
function notice(text) { $('notice').textContent = text; $('notice').hidden = !text }
function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node }
function render(next) {
  state = next
  if (!selected) selected = state.threads.find(t => t.day === today() && t.provider === state.selectedProvider)?.id || null
  const current = state.threads.find(t => t.id === selected)
  $('threads').replaceChildren(...state.threads.map(t => {
    const b = element('button', `thread ${t.id === selected ? 'selected' : ''}`)
    b.append(element('span', '', t.parentId ? '↳' : '◌'), element('span', 'thread-title', t.title))
    if (['starting', 'running', 'waiting'].includes(t.status)) b.append(element('small', '', t.status === 'waiting' ? 'needs you' : 'working'))
    b.onclick = () => { selected = t.id; render(state) }
    return b
  }))
  $('account-dot').classList.toggle('connected', !!state.account)
  const providerName = state.selectedProvider === 'claude' ? 'Claude' : 'ChatGPT'
  $('account-name').textContent = state.account?.email || (state.providerChoiceRequired ? 'Choose your assistant' : 'No connected subscription')
  $('account-detail').textContent = state.account ? `${providerName} · ${state.account.planType || 'subscription'}` : 'ChatGPT · Claude'
  $('login-button').textContent = 'Check existing accounts ↻'
  $('setup-note').textContent = state.account ? `Using your existing ${providerName} sign-in. Your plan’s usage limits apply.` : state.providerChoiceRequired ? 'Both are connected. Choose ChatGPT or Claude to begin.' : state.connected ? 'No supported sign-in found. Connect Codex or Claude Code, then check again.' : 'Checking your existing ChatGPT and Claude sign-ins…'
  if (!state.providerChoiceRequired) deferredProvider = false
  if (state.providerChoiceRequired && !deferredProvider && !$('provider-dialog').open) $('provider-dialog').showModal()
  if (!state.providerChoiceRequired && $('provider-dialog').open) $('provider-dialog').close()
  $('title').textContent = current?.title || 'Your space to get things done'
  const hasMessages = !!current?.messages.length
  $('welcome').hidden = hasMessages; $('conversation').hidden = !hasMessages
  const view = $('conversation'), atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 90
  $('messages').replaceChildren(...(current?.messages || []).map(m => {
    const node = element('article', `message ${m.role}`)
    node.append(element('span', 'role', { user: 'You', assistant: 'Amartya AI', error: 'Could not complete', task: 'Background task' }[m.role] || m.role), document.createTextNode(m.text))
    if (m.taskId) { const b = element('button', '', 'Open task'); b.onclick = () => { selected = m.taskId; render(state) }; node.append(b) }
    return node
  }))
  if (atBottom) view.scrollTop = view.scrollHeight
  $('activity').hidden = !current?.activity.length
  $('activity-list').replaceChildren(...(current?.activity || []).map(a => element('li', '', a.text)))
  const busy = ['starting', 'running', 'waiting'].includes(current?.status)
  $('send-button').disabled = sending || busy
  $('status-text').textContent = busy ? current.status === 'waiting' ? 'Waiting for your response' : 'Working on it…' : state.account ? `${providerName} · Ctrl+Windows for voice` : state.providerChoiceRequired ? 'Choose a provider to start' : 'Waiting for a connected account'
  renderApprovals()
}
function renderApprovals() {
  // Avoid destroying partially entered answers during streamed events.
  const ids = JSON.stringify(state.approvals.map(a => a.id))
  if ($('approvals').dataset.ids === ids) return
  $('approvals').dataset.ids = ids
  $('approvals').replaceChildren(...state.approvals.map(a => {
    const box = element('div', 'approval')
    box.append(element('strong', '', a.method.includes('requestUserInput') ? 'A quick question' : 'Your approval is needed'))
    const inputs = new Map()
    if (a.params.questions) for (const q of a.params.questions) {
      const label = element('label', '', q.question || q.header)
      const input = element('input'); input.placeholder = (q.options || []).map(o => o.label).join(' / ')
      label.append(input); box.append(label); inputs.set(q.id, input)
    } else box.append(element('pre', '', a.params.command || a.params.reason || a.params.message || JSON.stringify(a.params.permissions || a.params.changes || {}, null, 2)))
    const accept = element('button', '', a.params.questions ? 'Answer' : 'Allow once')
    const decline = element('button', '', 'Decline')
    const answer = allow => invoke('answer', { id: a.id, accept: allow, answers: allow ? Object.fromEntries([...inputs].map(([id, input]) => [id, input.value])) : {} }).catch(() => {})
    accept.onclick = () => answer(true); decline.onclick = () => answer(false)
    if (a.method === 'mcpServer/elicitation/request' && a.params.mode !== 'url') { accept.disabled = true; box.append(element('p', '', 'This sign-in form is not supported yet. Complete setup in the service first.')) }
    box.append(accept, decline)
    if (a.canApproveTask) {
      const task = element('button', 'primary', 'Approve task')
      task.title = 'Allow subsequent command and file-change requests in this task. New permission requests are reviewed separately.'
      task.onclick = () => invoke('answer', { id: a.id, accept: true, approveTask: true }).catch(() => {})
      box.append(task, element('small', '', 'Approve task covers commands and file changes until this task ends.'))
    }
    if (a.canRemember) {
      const always = element('button', '', 'Always approve')
      always.onclick = () => invoke('answer', { id: a.id, accept: true, remember: true }).catch(() => {})
      box.append(always, element('small', '', 'This exact request in this conversation until the app closes.'))
    }
    return box
  }))
}
async function submit() {
  const text = $('command').value.trim()
  if (!text || sending) return
  sending = true; $('send-button').disabled = true; notice('')
  try {
    const thread = state.threads.find(t => t.id === selected)
    if (!selected || (thread?.day && thread.day !== today())) selected = await invoke('new')
    $('command').value = ''
    await invoke('send', { threadId: selected, text })
  } catch { if (!$('command').value) $('command').value = text }
  finally { sending = false; render(state) }
}
$('send-button').onclick = submit
function today() {
  const date = new Date()
  return [date.getFullYear(), ...[date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0'))].join('-')
}
let journalRequest = 0
let displayedDay = today()
setInterval(() => {
  const day = today()
  if (day === displayedDay) return
  const previous = state.threads.find(t => t.id === selected)
  displayedDay = day
  if (previous?.day && !['running', 'starting', 'waiting'].includes(previous.status)) {
    selected = null
    render(state)
  }
}, 15000)
async function showJournal() {
  const request = ++journalRequest
  const period = $('journal-period').value, day = $('journal-date').value
  if (!day) return
  const result = await invoke('journal', { period, day })
  if (!result || request !== journalRequest) return
  const labels = { done: 'completed', failed: 'failed', interrupted: 'interrupted', unconfirmed: 'outcome unconfirmed' }
  const counts = Object.entries(result.counts).map(([key, count]) => count + ' ' + (labels[key] || key))
  $('journal-count').textContent = (period === 'week' ? 'Week of ' : '') + result.key + ' · ' + (counts.join(' · ') || 'No recorded requests')
  $('journal-results').replaceChildren(...result.tasks.slice().reverse().map(task => {
    const row = element('li')
    row.append(element('small', '', new Date(task.at).toLocaleString() + ' · ' + (labels[task.status] || task.status)),
      element('strong', '', task.request), element('p', '', task.outcome || 'No result recorded.'))
    for (const path of task.artifacts) row.append(element('code', '', path))
    return row
  }))
  $('journal-highlights').replaceChildren(...result.highlights.map(h =>
    element('li', '', h.day + ' · ' + h.request + ' — ' + (h.result || h.artifacts.join(', ')))))
}
$('journal-button').onclick = () => {
  $('journal-date').value = today()
  $('journal-dialog').showModal()
  void showJournal().catch(() => {})
}
for (const id of ['journal-date', 'journal-period']) $(id).onchange = () => void showJournal().catch(() => {})
$('command').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void submit() } }
$('new-chat').onclick = async () => { try { selected = await invoke('new'); render(state); $('command').focus() } catch {} }
$('login-button').onclick = async () => {
  $('login-button').disabled = true
  try { await invoke('refresh'); if (!state.account && !state.providerChoiceRequired) notice('No subscription login was found through Codex or Claude Code. Check Preferences for connection details.') }
  catch {} finally { $('login-button').disabled = false }
}
$('stop-button').onclick = () => invoke('stop').catch(() => {})
$('dictate-button').onclick = () => { $('command').focus(); invoke('voice-toggle').catch(() => {}) }
$('handy-open').onclick = () => invoke('handy-open').catch(() => {})
document.querySelectorAll('[data-prompt]').forEach(b => { b.onclick = () => { $('command').value = b.dataset.prompt; $('command').focus() } })
$('settings-button').onclick = () => {
  speechMessage('')
  invoke('speech-provider').then(showSpeechProvider).catch(error => speechMessage(error.message))
  $('provider-setting').value = state.selectedProvider || ''
  for (const option of $('provider-setting').options) if (option.value) option.disabled = !state.providers?.[option.value]?.available
  $('provider-status').textContent = Object.entries(state.providers || {}).map(([name, status]) => `${name === 'claude' ? 'Claude' : 'ChatGPT'}: ${status.detail}`).join('\n')
  $('speak-setting').checked = state.settings.speak ?? true
  $('wake-setting').checked = state.settings.wakeWord !== false
  invoke('wake-status').then(result => { $('wake-status').textContent = result?.enabled ? `Wake listener: ${result.status}. Say the name, wait for the voice panel, then speak your command.` : 'Wake listening is off.' }).catch(() => {})
  $('browser-setting').checked = state.settings.browser ?? false
  $('memory-setting').value = state.memory || ''
  $('model-setting').replaceChildren(element('option', '', state.selectedProvider === 'chatgpt' && state.models?.some(m => m.model === 'gpt-6.2-sol') ? 'Automatic - GPT-6.2 Sol (fast)' : 'Account default'))
  $('model-setting').firstChild.value = ''
  for (const model of state.models) { const option = element('option', '', model.displayName || model.model || model.id); option.value = model.model || model.id; $('model-setting').append(option) }
  $('model-setting').value = state.settings.model || ''
  $('settings-dialog').showModal()
  invoke('handy-status').then(result => {
    $('handy-status').textContent = result?.installed ? 'Handy detected. Open it to choose your microphone, downloaded model, and recording shortcut.' : 'Handy was not found in the usual Windows folders. Any dictation app can still type into the command box.'
  }).catch(() => {})
}
$('browser-help').onclick = () => invoke('browser-help').catch(() => {})
let speechUsesLocal = false
function speechMessage(text) {
  $('deepgram-message').textContent = text
  $('deepgram-message').hidden = !text
}
function showSpeechProvider({connected, loadError, useLocal}) {
  const saved = connected || loadError
  speechUsesLocal = useLocal
  $('deepgram-key').hidden = $('deepgram-connect').hidden = saved
  $('deepgram-change').hidden = $('deepgram-remove').hidden = !saved
  $('deepgram-local').hidden = !connected
  $('deepgram-local').textContent = useLocal ? 'Use Deepgram' : 'Use local voice'
  if (loadError) $('deepgram-status').textContent = 'Key saved. Windows could not unlock it. Amartya will retry.'
  else if (!saved) $('deepgram-status').textContent = 'Using local dictation and Windows voice.'
  else $('deepgram-status').textContent = useLocal ? 'Key saved · Using local voice' : 'Key saved · Using Deepgram Nova-3 and Aura-2 Orion'
}
$('deepgram-change').onclick = () => {
  $('deepgram-key').hidden = $('deepgram-connect').hidden = false
  $('deepgram-change').hidden = true
  $('deepgram-key').focus()
}
async function updateSpeech(action, payload) {
  const buttons = ['deepgram-connect','deepgram-change','deepgram-local','deepgram-remove'].map($)
  buttons.forEach(button => { button.disabled = true })
  speechMessage(action === 'connect-deepgram' ? 'Testing transcription and speech…' : '')
  try {
    showSpeechProvider(await invoke(action, payload))
    $('deepgram-key').value = ''
    speechMessage('')
  } catch (error) {
    speechMessage(error.message.replace(/^Error invoking remote method '[^']+': Error: /,''))
  } finally { buttons.forEach(button => { button.disabled = false }) }
}
$('settings-dialog').addEventListener('close',()=>{ $('deepgram-key').value='' })
$('deepgram-connect').onclick = async () => {
  const key = $('deepgram-key').value.trim()
  if (!key) { $('deepgram-key').focus(); return }
  await updateSpeech('connect-deepgram',{key})
}
$('deepgram-local').onclick = () => updateSpeech('local-voice',{enabled:!speechUsesLocal})
$('deepgram-remove').onclick=async()=>{
  if (window.confirm('Remove the saved Deepgram key from this Windows profile?')) await updateSpeech('disconnect-deepgram')
}
$('manual-login').onclick = async () => { try { await invoke('login'); notice('Finish the official account connection in your browser.'); $('settings-dialog').close() } catch {} }
$('save-settings').onclick = async () => {
  try {
    const nextProvider = $('provider-setting').value
    if (nextProvider && nextProvider !== state.selectedProvider) {
      await invoke('provider', { provider: nextProvider }); selected = null
      // Model identifiers are provider-specific; keep the new provider's default.
      $('model-setting').value = ''
    }
    const changedBrowser = state.settings.browser !== $('browser-setting').checked
    await invoke('settings', { speak: $('speak-setting').checked, wakeWord: $('wake-setting').checked, browser: $('browser-setting').checked, model: $('model-setting').value })
    await invoke('memory', { text: $('memory-setting').value })
    $('settings-dialog').close()
    if (changedBrowser) notice('Browser setting saved. Quit from the tray menu and reopen the app to apply it.')
  } catch {}
}
$('provider-dialog').addEventListener('cancel', () => { deferredProvider = true })
$('local-only').onclick = () => { deferredProvider = true; $('provider-dialog').close() }
document.querySelectorAll('[data-provider]').forEach(button => {
  button.onclick = async () => {
    try { await invoke('provider', { provider: button.dataset.provider }); selected = null; render(state); $('command').focus() } catch {}
  }
})
if (api) {
  api.onState(render); api.onNotice(notice); api.onFocus(() => $('command').focus())
  invoke('state').then(render).catch(() => {})
} else { render(state); notice('Interface preview — agent and desktop controls are available only in the Electron app.') }
