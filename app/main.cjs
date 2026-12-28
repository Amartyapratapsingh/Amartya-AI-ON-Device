const { app, BrowserWindow, ipcMain, globalShortcut, Tray, Menu, nativeImage, shell, Notification } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const root = path.resolve(__dirname, '..')
const smoke = process.env.PERSONAL_AI_SMOKE === '1'
const smokeAudio = smoke && process.env.PERSONAL_AI_SMOKE_WAV
if (smokeAudio) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', smokeAudio)
}
let window, tray, assistant, quitting = false
// Keep the existing data directory when changing the visible product name.
app.setPath('userData', path.join(app.getPath('appData'), 'personal-ai-windows'))
app.setName('Amartya AI')
let voicePending = false
const { VoiceOverlay } = require('./voice-overlay.cjs')
const { taskOverlayState } = require('../src/overlay-state.cjs')
const { voiceQuestion, approvalDecision } = require('../src/voice-question.cjs')
const { wakeGreeting } = require('../src/voice-greeting.cjs')
const voiceOverlay = new VoiceOverlay()
const { captureTarget, describeTarget, referencesWindow } = require('../src/voice-target.cjs')
let voiceTarget = null
const listWindows = () => assistant.desktop.run({ action: 'windows_list' }).catch(() => [])
async function contextForVoice(text) {
  return referencesWindow(text) ? describeTarget(voiceTarget, await listWindows()) : ''
}
let voiceRecording = false, voiceThread = null, voiceBusy = false
let wakeCapture = null
let voiceHelper, voiceShortcutReady = false
let wakeListener, wakeTimer
let captureId = 0, transcription, question, autoListen = false
let reprompted = false, dismissedQuestion = null
let voiceSession = false
function retryQuestion(message) {
  if (!question || reprompted) return
  reprompted = true
  voiceOverlay.state({ message })
  if (assistant.store.state.settings.speak) assistant.speech.say(message)
  autoListen = true
}
let liveTranscript
function cancelCapture() {
  liveTranscript?.close()
  liveTranscript = null
  if (wakeCapture !== null) { wakeCapture = null; void wakeListener?.stop() }
  captureId++
  transcription?.abort()
  transcription = null
  voicePending = false
  voiceRecording = false
}
function syncWakeListening() {
  if (!wakeListener || !assistant || (smoke && !smokeAudio) || quitting) return
  const enabled = assistant.store.state.settings.wakeWord !== false
  if (autoListen && question && !assistant.speech.child && !assistant.speech.queue.length && !voicePending && !voiceRecording) {
    autoListen = false
    void toggleVoice()
    return
  }
  if (smoke) return
  if (wakeCapture !== null) return
  const available = !voiceRecording && !voicePending && !voiceBusy && !assistant.speech.child && !assistant.speech.queue.length
  if (enabled && available) wakeListener.start()
  else void wakeListener.stop()
}
async function registerVoiceShortcut() {
  const { spawn } = require('node:child_process')
  const { createInterface } = require('node:readline')
  await new Promise(resolve => {
    voiceHelper = spawn(path.join(root, 'native', 'bin', 'WindowsBridge.exe'), ['--voice-shortcut'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const timer = setTimeout(resolve, 4000)
    const finish = () => { clearTimeout(timer); resolve() }
    createInterface({ input: voiceHelper.stdout }).on('line', line => {
      line = line.replace(/^\uFEFF/, '').trim()
      if (line === 'ready') { voiceShortcutReady = true; finish() }
      else if (line === 'voice') void toggleVoice()
      else if (line === 'error') finish()
    })
    voiceHelper.on('error', finish)
    voiceHelper.stdin.on('error', () => {})
    voiceHelper.on('exit', () => { voiceShortcutReady = false; finish() })
  })
  if (!voiceShortcutReady) send('notice', 'Ctrl+Windows could not be enabled. Use the Start / stop voice button.')
}
async function toggleVoice(fromWake = false) {
  if ((smoke && !smokeAudio) || voicePending || voiceBusy) return
  if (voiceRecording) { voiceOverlay.panel?.webContents.send('finish-capture'); return }
  const id = ++captureId
  const nativeCapture = fromWake && !!wakeListener?.triggered
  autoListen = false
  voicePending = true
  try {
    if (nativeCapture) wakeCapture = id
    const microphoneReleased = nativeCapture ? undefined : wakeListener?.stop()
    assistant.speech.stop()
    if (!question) voiceThread = null
    const windows = await listWindows()
    if (captureId !== id) return
    voiceTarget = captureTarget(windows, process.pid, question ? voiceTarget : null, !!BrowserWindow.getFocusedWindow())
    window.hide()
    await Promise.all([microphoneReleased, voiceOverlay.open({ focus: false })])
    if (captureId !== id) return
    voiceSession = true
    if (fromWake) {
      const store = assistant.store
      const greeting = wakeGreeting(store.state.lastWakeGreeting)
      store.state.lastWakeGreeting = greeting.memory
      store.save()
      voiceOverlay.state({ message: 'Amartya AI', reply: greeting.text, recording: false, processing: false, busy: false, error: '' })
    }
    voiceRecording = true
    assistant.prewarm() // Get ready while the user is still speaking.
    voiceOverlay.state({ captureId: id, nativeCapture, fast: !!assistant.speech.cloud?.enabled(), greetOnSilence: nativeCapture && assistant.store.state.settings.speak && !question, recording: true, processing: false, error: '', busy: false, reply: question?.reply || question?.text || (fromWake ? voiceOverlay.current.reply : undefined), shortAnswer: question?.kind === 'approval', message: 'Opening microphone' })
  } catch (error) { cancelCapture(); voiceOverlay.state({ recording: false, error: error.message }); send('notice', error.message) }
  finally { if (captureId === id) voicePending = false }
}
async function closeVoice() {
  if (voicePending && !transcription) assistant.speech.stop()
  if (question) dismissedQuestion = question.key
  cancelCapture()
  voiceTarget = null
  question = null; autoListen = false; voiceSession = false; voiceThread = null; voiceBusy = false
  voiceOverlay.close()
}
async function stopWork() {
  await closeVoice()
  return assistant.stopAll()
}

async function submitVoice(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 30000) throw new Error('Enter a command first.')
  const submittedCapture = captureId
  const prompt = question
  if (prompt && voiceQuestion(assistant.thread(voiceThread), [...assistant.approvals.values()])?.key !== prompt.key)
    throw new Error('That question has already ended.')
  autoListen = false
  if (/^(?:stop listening|never mind|nevermind|end conversation)[.!?]*$/i.test(text.trim()) ||
      (prompt?.kind === 'next-task' && /^(?:no|no thanks|nothing(?: else)?|that['’]?s all|all done|thank you)[.!?]*$/i.test(text.trim()))) {
    assistant.speech.stop()
    return closeVoice()
  }
  if (prompt?.kind === 'approval') {
    if (prompt.canApproveTask && /^approve (?:this |the )?task[.!?]*$/i.test(text.trim()))
      return assistant.answer({ id: prompt.id, accept: true, approveTask: true })
    if (prompt.rule && /^always approve[.!?]*$/i.test(text.trim())) return assistant.answer({ id: prompt.id, accept: true, remember: true })
    const accept = approvalDecision(text)
    if (accept === null) {
      voiceOverlay.state({ error: 'Say Yes to allow once, or No to decline. You can then give a corrected command.' })
      retryQuestion('Please say yes to allow once, or no to decline.')
      return
    }
    return assistant.answer({ id: prompt.id, accept })
  }
  if (prompt?.kind === 'input') {
    const normalize = s => s.trim().toLowerCase().replace(/[.!?]+$/, '')
    const choice = prompt.choices.find(choice => normalize(choice) === normalize(text))
    const context = choice ? '' : await contextForVoice(text)
    if (submittedCapture !== captureId) return
    const answer = choice || [text.trim(), context].filter(Boolean).join('\n')
    return assistant.answer({ id: prompt.id, accept: true, answers: { [prompt.questionId]: answer } })
  }
  voiceBusy = true
  voiceOverlay.state({ busy: true, error: '', message: 'Sending your command…' })
  try {
    const voiceContext = await contextForVoice(text)
    if (submittedCapture !== captureId) return
    if (!prompt || prompt.kind === 'next-task') voiceThread = assistant.dailyThread().id
    await assistant.send({ threadId: voiceThread, text: text.trim(), voiceContext })
  } catch (error) { voiceBusy = false; voiceOverlay.state({ busy: false, error: error.message }); throw error }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  return
}
let mainLoaded = false
let openRequested = process.argv.includes('--open-main')
app.on('second-instance', (_event, argv) => {
  if (argv.includes('--startup') || quitting) return
  if (mainLoaded) void show()
  else openRequested = true
})

function createMainWindow() {
  const window = new BrowserWindow({ width: 1180, height: 820, minWidth: 760, minHeight: 600, show: false, title: 'Amartya AI', backgroundColor: '#101715', icon: icon(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  window.setMenuBarVisibility(false)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(voiceRecording && contents === voiceOverlay.panel?.webContents && permission === 'media' &&
      details.isMainFrame && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio')
  })
  window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide() } })
  return window
}
let openingMain
function show() {
  if (!openingMain) openingMain = showMainHere().catch(e => send('notice', e.message)).finally(() => { openingMain = null })
  return openingMain
}
async function showMainHere() {
  if (!await require('./current-desktop.cjs').onCurrentDesktop(window)) {
    const previous = window
    const draft = await previous.webContents.executeJavaScript("({ text: document.getElementById('command').value, selected })")
    window = createMainWindow()
    try {
      await window.loadFile(path.join(__dirname, 'index.html'))
      await window.webContents.executeJavaScript("selected = " + JSON.stringify(draft.selected) + "; render(state); document.getElementById('command').value = " + JSON.stringify(draft.text))
    } catch (error) { window.destroy(); window = previous; throw error }
    previous.destroy()
  }
  const { screen } = require('electron')
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  if (screen.getDisplayMatching(window.getBounds()).id !== screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id) {
    const [w, h] = window.getSize()
    window.setPosition(area.x + Math.max(0, Math.round((area.width - w) / 2)), area.y + Math.max(0, Math.round((area.height - h) / 2)))
  }
  window.show(); window.focus(); window.webContents.send('focus-command')
}
function send(channel, value) { if (window && !window.isDestroyed()) window.webContents.send(channel, value) }
function icon() {
  const pixels = Buffer.alloc(32 * 32 * 4)
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const i = (y * 32 + x) * 4
    const wave = x >= 6 && x <= 25 && (x % 5 < 2) && Math.abs(y - 16) < (x % 3 + 1) * 3
    pixels[i] = wave ? 220 : 90; pixels[i + 1] = wave ? 245 : 110; pixels[i + 2] = wave ? 230 : 35; pixels[i + 3] = 255
  }
  return nativeImage.createFromBitmap(pixels, { width: 32, height: 32 })
}
app.whenReady().then(async () => {
  const [{ CodexClient }, { Store }, { WindowsTools }, { Speech }, { Assistant }, { ClaudeClient }, { GeminiClient }, { ProviderClient }] = await Promise.all([
    import('../src/codex.mjs'), import('../src/store.mjs'), import('../src/tools.mjs'), import('../src/speech.mjs'), import('../src/assistant.mjs'),
    import('../src/claude.mjs'), import('../src/gemini.mjs'), import('../src/providers.mjs'),
  ])
  const dataDir = smoke ? path.join(root, '.local', 'smoke') : app.isPackaged ? app.getPath('userData') : path.join(root, '.local')
  const store = new Store(dataDir)
  const archiveTimer = setInterval(() => store.archiveClosedPeriods(), 30000)
  app.once('before-quit', () => clearInterval(archiveTimer))
  const { WakeWord } = await import('../src/wake-word.mjs')
  wakeListener = new WakeWord(root)
  wakeListener.on('wake', () => {
    if (!voiceRecording && !voicePending && !voiceBusy && store.state.settings.wakeWord !== false &&
        !assistant.speech.child && !assistant.speech.queue.length) void toggleVoice(true)
    else void wakeListener.stop()
  })
  wakeListener.on('status', status => {
    if (status === 'error' && wakeCapture !== null) {
      cancelCapture()
      voiceOverlay.state({ recording: false, message: 'Microphone disconnected. Try again.' })
    }
    tray?.setToolTip(`Amartya AI — Wake word: ${status} — Ctrl+Windows`)
    fs.writeFileSync(path.join(dataDir, 'wake-status.json'), JSON.stringify({ status, updatedAt: new Date().toISOString() }))
    if (status === 'error') send('notice', 'Wake listening will retry automatically. Check your default microphone and Windows microphone permission if this continues.')
  })
  const client = new ProviderClient({ chatgpt: new CodexClient({ root, dataDir }), claude: new ClaudeClient({ root }), gemini: new GeminiClient({ root }) })
  const { DeepgramVoice } = await import('../src/deepgram.mjs')
  const { LiveTranscript } = await import('../src/deepgram-live.mjs')
  const voice = new DeepgramVoice(dataDir, require('electron').safeStorage)
  const speechStatus = () => voice.status(store.state.settings.useLocalVoice === true)
  const cloud = {
    enabled: () => !store.state.settings.useLocalVoice && voice.status().connected,
    localUnavailable: () => send('notice','Install a male Windows speech voice to hear local replies.'),
    notice: () => send('notice','Deepgram speech unavailable. Using Windows voice for this reply.'),
    async speak(text, signal) {
      const pcm = await voice.synthesize(text, signal)
      signal.throwIfAborted()
      const id = require('node:crypto').randomUUID()
      await new Promise((resolve,reject) => {
        const contents = window.webContents
        const finish = ok => {
          clearTimeout(timer)
          ipcMain.off('speech-finished', ended)
          signal.removeEventListener('abort', stop)
          if (!contents.isDestroyed()) contents.send('speech-stop',id)
          if (ok) resolve(); else reject(new Error('Playback interrupted.'))
        }
        const stop = () => finish(false)
        const ended = (event, reply) => {
          if (event.sender === contents && event.senderFrame === contents.mainFrame && reply?.id === id) finish(reply.ok === true)
        }
        const timer = setTimeout(stop, 5000 + pcm.length / 16)
        ipcMain.on('speech-finished',ended)
        signal.addEventListener('abort',stop,{once:true})
        contents.send('speech-play',{id,pcm})
      })
    },
  }
  assistant = new Assistant({ client, store, desktop: new WindowsTools(root), speech: new Speech(root, cloud), dataDir })
  window = createMainWindow()
  tray = new Tray(icon())
  tray.setToolTip('Amartya AI — Ctrl+Windows')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Toggle wake-word listening', click: () => { wakeListener.reset(); assistant.settings({ wakeWord: !store.state.settings.wakeWord }); syncWakeListening() } },
    { label: 'Start / finish voice — Ctrl+Windows', click: () => void toggleVoice() },
    { label: 'Open Amartya AI ? Ctrl+Shift+A', click: show },
    { label: 'Stop all work', click: () => void stopWork() },
    { type: 'separator' }, { label: 'Quit', click: () => { quitting = true; app.quit() } },
  ]))
  tray.on('double-click', show)
  assistant.on('state', state => {
    send('state', state)
    if (!voiceSession) return
    const thread = state.threads.find(t => t.id === voiceThread)
    if (!thread) return
    const overlayState = taskOverlayState(thread)
    const next = voiceQuestion(thread, state.approvals)
    if (question?.key !== next?.key) {
      cancelCapture()
      question = next
      reprompted = false
      autoListen = !!next && next.key !== dismissedQuestion && (!smoke || !!smokeAudio)
      if (autoListen && next.kind !== 'conversation' && state.settings.speak) assistant.speech.say(next.text)
    } else if (voiceRecording || voicePending) return
    if (next) Object.assign(overlayState, { busy: false, reply: next.reply || next.text, message: next.kind === 'approval' ? 'Your approval is needed' : 'Your reply', question: true })
    else overlayState.question = false
    voiceBusy = overlayState.busy
    const yesNo = next?.kind === 'input' ? next.choices?.length === 2 && ['yes','no'].every(v => next.choices.some(c => c.toLowerCase() === v)) :
      next?.kind === 'conversation' && /(?:^|[.!?]\s+)(?:do|does|did|would|should|shall|can|could|is|are|have)\b[^?]*\?\s*$/i.test(next.text)
    voiceOverlay.state({ ...overlayState, yesNo, approval: next?.kind === 'approval', canApproveTask: !!next?.canApproveTask, canRemember: !!next?.rule, questionKey: next?.key, processing: false, error: '' })
    if (voiceBusy && !voiceOverlay.panel) void voiceOverlay.open({ focus: false }).catch(e => send('notice', e.message))
  })
  ipcMain.handle('voice-overlay', async (event, { action, text } = {}) => {
    if (!voiceOverlay.owns(event)) throw new Error('Untrusted sender')
    if (action === 'fit') return voiceOverlay.fit(text)
    if (action === 'open-main') return show()
    if (action === 'stop') return stopWork()
    if (action === 'toggle') return toggleVoice()
    if (action === 'close') return closeVoice()
    if (action === 'audio-frame') {
      if (voiceRecording && text?.id === captureId && cloud.enabled() && text.pcm instanceof Int16Array && text.pcm.length && text.pcm.length <= 16000) {
        liveTranscript ??= new LiveTranscript(voice.key)
        liveTranscript.write(text.pcm)
      }
      return
    }
    if (action === 'wake-stream' && text === captureId && wakeCapture === text && voiceRecording) {
      const panel = voiceOverlay.panel
      wakeListener.streamTo(frame => panel.webContents.send('wake-audio', text, frame))
      return
    }
    if (action === 'type-instead') {
      if (!voiceRecording || text !== captureId) return
      cancelCapture()
      autoListen = false
      voiceOverlay.state({ recording: false, processing: false, message: 'Type your reply' })
      return
    }
    if (action === 'quick-answer') {
      const choices = question?.kind === 'approval' ? ['Approve', 'Reject', ...(question.canApproveTask ? ['Approve task'] : []), ...(question.rule ? ['Always approve'] : [])] : ['Yes', 'No']
      if (!question || text?.key !== question.key || !choices.includes(text.word)) return
      cancelCapture()
      assistant.speech.stop()
      voiceOverlay.state({ recording: false, processing: false })
      return submitVoice(text.word)
    }
    if (action === 'captured') {
      if (!voiceRecording || text?.id !== captureId) return
      const id = captureId
      const fromWake = wakeCapture === id
      if (fromWake) { wakeCapture = null; void wakeListener.stop() }
      voiceRecording = false
      if (!text.pcm) {
        liveTranscript?.close()
        liveTranscript = null
        if (fromWake && text.reason === 'greet' && voiceOverlay.current.reply) {
          voicePending = true
          voiceOverlay.state({ recording: false, message: 'Amartya AI' })
          assistant.speech.say(voiceOverlay.current.reply)
          while (id === captureId && (assistant.speech.child || assistant.speech.queue.length)) await new Promise(resolve => setTimeout(resolve, 50))
          if (id === captureId) { voicePending = false; await toggleVoice() }
          return
        }
        if (text.reason === 'empty' && question?.kind === 'next-task') return closeVoice()
        const message = text.reason === 'microphone' ? 'Microphone unavailable. Check Windows microphone access or type below.' :
          text.reason === 'limit' ? 'Recording reached 90 seconds. Try a shorter command.' : 'No speech heard. Ready when you are.'
        voiceOverlay.state({ recording: false, message })
        if (text.reason === 'empty') retryQuestion('I’m still here. What would you like to do?')
        return
      }
      voicePending = true
      transcription = new AbortController()
      const useDeepgram = cloud.enabled()
      voiceOverlay.state({ recording: false, processing: true, message: useDeepgram ? 'Transcribing with Deepgram' : 'Transcribing with Handy' })
      try {
        const signal = transcription.signal
        let words
        if (useDeepgram) {
          words = await liveTranscript?.finish()
          signal.throwIfAborted()
          if (!words) words = await voice.transcribe(text.pcm,signal)
        } else {
          const { transcribeVoice } = await import('../src/handy.mjs')
          words = await transcribeVoice(text.pcm,signal)
        }
        if (id !== captureId) return
        liveTranscript?.close()
        liveTranscript = null
        voicePending = false
        voiceOverlay.state({ processing: false, message: words ? 'Heard you' : 'No words recognized' })
        if (words && text.reason === 'limit') {
          voiceOverlay.state({ draft: words, draftId: id, reply: '', message: 'Recording limit reached. Review your words before sending.' })
        } else if (words) await submitVoice(words)
        else retryQuestion('Could you say your answer again?')
      } catch (e) { if (id === captureId) voiceOverlay.state({ processing: false, error: e.message }) }
      finally { if (id === captureId) { liveTranscript?.close(); liveTranscript = null; transcription = null; voicePending = false } }
      return
    }
    if (action === 'send') {
      if (voiceRecording || voiceBusy || voicePending) throw new Error('Finish recording before sending.')
      if (typeof text !== 'string' || !text.trim() || text.length > 30000) throw new Error('Enter a command first.')
      return submitVoice(text)
    }
    throw new Error('Unknown voice action')
  })
  assistant.on('notice', message => send('notice', message))
  assistant.on('taskDone', task => { if (Notification.isSupported()) new Notification({ title: task.title, body: task.text.slice(0, 200) }).show() })
  ipcMain.handle('assistant', async (event, { action, payload = {} } = {}) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Untrusted sender')
    switch (action) {
      case 'state': return assistant.snapshot()
      case 'speech-provider': return speechStatus()
      case 'connect-deepgram':
        await voice.connect(payload.key)
        assistant.settings({useLocalVoice:false})
        return speechStatus()
      case 'local-voice':
        assistant.settings({useLocalVoice:payload.enabled})
        return speechStatus()
      case 'disconnect-deepgram':
        voice.disconnect()
        return speechStatus()
      case 'wake-status': return { status: wakeListener.status, enabled: store.state.settings.wakeWord !== false }
      case 'voice-toggle': return toggleVoice()
      case 'handy-status': {
        const { findHandy } = await import('../src/handy.mjs')
        return { installed: !!findHandy() }
      }
      case 'handy-open': {
        const { findHandy } = await import('../src/handy.mjs')
        const executable = findHandy()
        if (!executable) throw new Error('Handy was not found in the usual Windows installation folders.')
        const error = await shell.openPath(executable)
        if (error) throw new Error(error)
        return { opened: true }
      }
      case 'send': return assistant.send(payload)
      case 'new': return assistant.dailyThread().id
      case 'journal': return assistant.journal(payload.period, payload.day)
      case 'stop': return stopWork()
      case 'answer': return assistant.answer(payload)
      case 'settings': {
        assistant.settings(payload)
        if (typeof payload.wakeWord === 'boolean') wakeListener.reset()
        syncWakeListening()
        return
      }
      case 'provider': return assistant.selectProvider(payload.provider)
      case 'memory':
        if (typeof payload.text !== 'string' || payload.text.length > 12000) throw new Error('Memory must be at most 12,000 characters.')
        store.state.memory = payload.text; assistant.changed(); return
      case 'refresh': if (!assistant.connected) await assistant.connect(); return assistant.refreshAccount()
      case 'login': {
        const login = await assistant.login()
        if (login.authUrl) {
          const url = new URL(login.authUrl)
          if (url.protocol !== 'https:' || !['auth.openai.com', 'auth0.openai.com', 'chatgpt.com'].includes(url.hostname)) throw new Error('Unexpected sign-in URL from Codex.')
          await shell.openExternal(login.authUrl)
        }
        return { started: Boolean(login.authUrl) }
      }
      case 'fast-help': return shell.openExternal('https://github.com/AliSharjeell/BUADive/releases')
      case 'browser-help': return shell.openExternal('https://github.com/microsoft/playwright/blob/main/packages/extension/README.md')
      default: throw new Error('Unknown action')
    }
  })
  await window.loadFile(path.join(__dirname, 'index.html'))
  mainLoaded = true
  if (!smoke && openRequested) await show()
  require('electron').powerMonitor.on('resume', async () => {
    await wakeListener.stop(); wakeListener.reset(); syncWakeListening()
  })
  if (!globalShortcut.register('Control+Shift+A', show)) send('notice', 'Ctrl+Shift+A is unavailable. Open Amartya AI from the tray.')
  await registerVoiceShortcut()
  if (!globalShortcut.register('Control+Alt+Escape', () => void stopWork())) send('notice', 'Stop shortcut is unavailable. Use the Stop all button.')
  if (!smoke) { syncWakeListening(); wakeTimer = setInterval(syncWakeListening, 250) }
  try { await assistant.connect(); if (!smoke) assistant.prewarm() } catch (e) { send('notice', e.message) }
  if (smoke) {
    const typed = { id: 'smoke-typed', status: 'running', messages: [], activity: [] }
    const typedState = { ...assistant.snapshot(), threads: [typed] }
    assistant.emit('state', typedState)
    typed.status = 'done'
    typed.messages.push({ id: 'smoke-question', role: 'assistant', text: 'Which app?' })
    assistant.emit('state', typedState)
    const typedTaskStayedQuiet = !autoListen && !voiceOverlay.panel && !voiceOverlay.creating
    await voiceOverlay.open()
    voiceOverlay.state({ recording: true })
    const overlayChecks = { typedTaskStayedQuiet, mainHiddenDuringVoice: !window.isVisible(), auraWindows: voiceOverlay.auras.length, voicePanelVisible: voiceOverlay.panel.isVisible() }
    voiceOverlay.state({ busy: false, recording: false, approval: true, canRemember: true, question: true,
      message: 'Your approval is needed', reply: 'Run a command?', questionKey: 'smoke-approval' })
    overlayChecks.inlineApprovalChoices = await voiceOverlay.panel.webContents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => resolve(['Yes','No','always'].map(id => { const b = document.getElementById(id); return b.offsetWidth ? b.textContent : ''; }).join('|'))))")
    voiceOverlay.state({ approval: false, canRemember: false, question: false, questionKey: null, reply: '', recording: true })
    if (smokeAudio) {
      const original = assistant.send
      const submissions = []
      assistant.send = async ({ threadId, text }) => {
        submissions.push({ threadId, text })
        const t = assistant.thread(threadId)
        t.status = 'running'
        assistant.changed()
        t.messages.push({ id: String(submissions.length), role: 'assistant',
          text: submissions.length === 1 ? 'Which app did you mean?' : 'Finished.' })
        t.status = 'done'
        assistant.changed()
      }
      try {
        await toggleVoice(true)
        overlayChecks.wakeGreeted = /sir/i.test(voiceOverlay.current.reply || '')
        const deadline = Date.now() + 90000
        while (submissions.length < 3 && Date.now() < deadline && !voiceOverlay.current.error) {
          syncWakeListening()
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        overlayChecks.handsFreeTranscript = submissions[0]?.text || voiceOverlay.current.error || voiceOverlay.current.message
        overlayChecks.handsFreeFollowUp = submissions.length === 3 && submissions.every(s => s.threadId === submissions[0].threadId) &&
          submissions.every(s => /calculator/i.test(s.text))
        overlayChecks.nextTaskPrompt = question?.kind === 'next-task'
      } finally {
        assistant.send = original
        await closeVoice()
        await voiceOverlay.open()
        voiceOverlay.state({ recording: true })
      }
    }
    overlayChecks.voiceOnCurrentDesktop = await require('./current-desktop.cjs').onCurrentDesktop(voiceOverlay.panel)
    await voiceOverlay.panel.webContents.executeJavaScript("document.getElementById('transcript').value = 'Open Chrome and help me get started.'")
    await voiceOverlay.panel.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    fs.writeFileSync(path.join(dataDir, 'voice-panel.png'), (await voiceOverlay.panel.webContents.capturePage()).toPNG())
    voiceOverlay.state({ recording: false, busy: true, title: 'Researching your request', detail: 'Working in your browser', pointerLabel: 'Amartya AI · working' })
    await voiceOverlay.panel.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    overlayChecks.compactWorkingHeight = voiceOverlay.panel.getBounds().height
    overlayChecks.workingBarVisible = await voiceOverlay.panel.webContents.executeJavaScript("getComputedStyle(document.querySelector('.work-bar')).display !== 'none' && getComputedStyle(document.querySelector('section')).display === 'none'")
    fs.writeFileSync(path.join(dataDir, 'working-bar.png'), (await voiceOverlay.panel.webContents.capturePage()).toPNG())
    const aura = voiceOverlay.auras[0]
    clearInterval(voiceOverlay.pointerTimer); voiceOverlay.pointerTimer = null
    aura.webContents.send('aura-pointer', { visible: true, x: 420, y: 300 })
    await aura.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    overlayChecks.pointerBadgeVisible = await aura.webContents.executeJavaScript("!document.getElementById('cursor-halo').hidden")
    await aura.webContents.executeJavaScript("document.body.style.background = '#1e293b'; new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    fs.writeFileSync(path.join(dataDir, 'working-aura.png'), (await aura.webContents.capturePage()).toPNG())
    voiceOverlay.state({ busy: false, recording: false, message: 'Finished', reply: 'Your request is complete.' })
    overlayChecks.auraContinuousAfterCompletion = voiceOverlay.auras.every(w => w.isVisible())
    overlayChecks.pointerTrackingStopped = !voiceOverlay.pointerTimer
    overlayChecks.dotWave = await aura.webContents.executeJavaScript(`new Promise(resolve => {
      const canvas = document.getElementById('dot-wave');
      const first = canvas.toDataURL(); const start = performance.now(); const frame = Number(canvas.dataset.frame);
      function check(now) { if (now - start < 400) return requestAnimationFrame(check); resolve({ framesAdvanced: Number(canvas.dataset.frame) > frame, pixelsChanged: canvas.toDataURL() !== first }); }
      requestAnimationFrame(check);
    })`)
    voiceOverlay.close()
    overlayChecks.auraClosedOnDismiss = voiceOverlay.auras.length === 0
    const checks = await window.webContents.executeJavaScript(`(() => {
      document.getElementById('settings-button').click();
      const settingsOpened = document.getElementById('settings-dialog').open;
      document.getElementById('settings-dialog').close();
      document.getElementById('dictate-button').click();
      return { title: document.title, settingsOpened, commandFocused: document.activeElement.id === 'command', horizontalOverflow: document.documentElement.scrollWidth > innerWidth, bridgeAvailable: !!window.personalAI };
    })()`)
    const providerChecks = await window.webContents.executeJavaScript(`(() => {
      const original = state;
      render({ ...original, account: { type: 'gemini' }, selectedProvider: 'gemini' });
      const result = { geminiShown: document.getElementById('account-detail').textContent.startsWith('Gemini') };
      render(original);
      return result;
    })()`)
    // Redact account identity before taking an automated UI-test image.
    await window.webContents.executeJavaScript(`document.getElementById('account-name').textContent = 'ChatGPT connected'; document.getElementById('notice').hidden = true`)
    const screenshot = await window.webContents.capturePage()
    fs.writeFileSync(path.join(dataDir, 'ui.png'), screenshot.toPNG())
    fs.writeFileSync(path.join(dataDir, 'result.json'), JSON.stringify({ ...checks, ...providerChecks, ...overlayChecks, voiceShortcutRegistered: voiceShortcutReady, mainShortcutRegistered: globalShortcut.isRegistered('Control+Shift+A'), connected: assistant.connected, signedIn: !!assistant.account, models: assistant.models.length, selectedProvider: client.selected, providers: client.statuses }, null, 2))
    quitting = true; app.quit()
  }
}).catch(error => {
  if (quitting) return
  require('electron').dialog.showErrorBox('Amartya AI could not start', error.message)
  quitting = true; app.quit()
})
app.on('before-quit', () => {
  quitting = true
  clearInterval(wakeTimer)
  cancelCapture()
  void wakeListener?.stop()
  voiceOverlay.close()
  voiceHelper?.stdin.end()
  voiceHelper?.kill()
  assistant?.desktop.stop(); assistant?.speech.stop(); assistant?.client.stop()
  globalShortcut.unregisterAll()
})
