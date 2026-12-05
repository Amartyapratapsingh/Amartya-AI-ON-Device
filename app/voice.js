const auraOnly = new URLSearchParams(location.search).has('aura')
if (auraOnly) {
  document.body.classList.add('aura-only')
  let active = false
  const halo = document.getElementById('cursor-halo')
  window.amarAura.onState(s => {
    active = !!s.busy && !s.waiting
    halo.hidden = !active
    document.getElementById('cursor-label').textContent = s.pointerLabel || 'Amartya AI · working'
  })
  window.amarAura.onPointer(p => {
    halo.hidden = !active || !p.visible
    halo.style.transform = `translate(${p.x}px, ${p.y}px)`
    const label = document.getElementById('cursor-label')
    label.style.left = p.x > innerWidth - 150 ? '-130px' : '15px'
    label.style.top = p.y > innerHeight - 55 ? '-35px' : '21px'
  })
} else {
  const $ = id => document.getElementById(id)
  const api = window.amarVoice
  new ResizeObserver(() => { void api.invoke('fit', document.querySelector('.capsule').offsetHeight + 16).catch(() => {}) }).observe(document.querySelector('.capsule'))
  let startedCapture, promptKey, shownDraft
  api.onFinish(() => finishCapture('finish'))
  const act = async (action, text) => { try { await api.invoke(action, text) } catch (e) { $('status').textContent = 'Could not complete'; $('hint').textContent = e.message } }
  $('toggle').onclick = () => act('toggle')
  $('type-instead').onclick = async () => { await act('type-instead', startedCapture); $('transcript').focus() }
  $('close').onclick = () => act('close')
  $('open-main').onclick = () => act('open-main')
  $('stop-work').onclick = () => act('stop')
  $('send').onclick = () => act('send', $('transcript').value)
  $('transcript').onbeforeinput = () => { if (capture) void act('type-instead', startedCapture) }
  for (const id of ['Yes', 'No', 'always', 'approve-task']) $(id).onclick = () => act('quick-answer', { key: promptKey, word: $(id).textContent })
  $('transcript').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!$('send').disabled) $('send').click() } }
  document.onkeydown = e => { if (e.key === 'Escape') void act(document.body.classList.contains('working') ? 'stop' : 'close') }
  api.onState(s => {
    promptKey = s.questionKey
    $('quick').hidden = !s.question || !(s.approval || s.yesNo)
    $('Yes').textContent = s.approval ? 'Approve' : 'Yes'
    $('No').textContent = s.approval ? 'Reject' : 'No'
    $('always').hidden = !s.canRemember
    $('approve-task').hidden = !s.canApproveTask
    $('reply').hidden = !s.reply
    $('reply').textContent = s.reply || ''
    if (s.recording && s.captureId && s.captureId !== startedCapture) {
      startedCapture = s.captureId
      $('transcript').value = ''
      void startCapture(startedCapture, s.shortAnswer, s.nativeCapture, s.greetOnSilence, s.fast)
    } else if (!s.recording && capture) releaseCapture()
    if (s.draft && shownDraft !== s.draftId) {
      shownDraft = s.draftId
      $('transcript').value = s.draft
    }
    document.body.classList.toggle('recording', !!s.recording)
    document.body.classList.toggle('working', !!s.busy)
    document.body.classList.toggle('waiting', !!s.waiting)
    $('work-title').textContent = s.title || s.message || 'Amartya AI is working'
    $('work-detail').textContent = s.waiting ? 'Your approval is needed' : s.detail || 'Working on your request'
    $('status').textContent = s.message || (s.recording ? 'Your voice, your command' : 'Review your words')
    $('hint').textContent = s.recording ? 'Pause to send' : s.question ? 'Reply by voice or text' : 'Ctrl + Windows to speak'
    if (s.approval) $('hint').textContent = s.canRemember ? 'Always approve repeats this exact request in this conversation until the app closes.' : 'Approve once or reject this request.'
    if (s.canApproveTask) $('hint').textContent = 'Approve task allows commands and file changes until this task ends.'
    $('send').disabled = !!s.recording || !!s.busy || !!s.processing
    $('toggle').textContent = s.recording ? 'Finish' : 'Listen'
    $('send').hidden = !!s.recording || !!s.processing
    document.body.classList.toggle('question', !!s.question)
    $('toggle').disabled = !!s.busy || !!s.processing
    $('type-instead').hidden = !s.recording
    $('transcript').hidden = !!s.recording || !!s.processing
    if (s.error) $('hint').textContent = s.error
  })
}
