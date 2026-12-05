const busyStates = new Set(['starting', 'running', 'waiting'])
function taskOverlayState(thread) {
  const busy = busyStates.has(thread.status)
  const waiting = thread.status === 'waiting'
  const request = thread.messages.findLast(m => m.role === 'user')
  const last = thread.messages.slice(thread.messages.lastIndexOf(request) + 1).findLast(m => ['assistant', 'error'].includes(m.role))
  const latest = thread.activity.at(-1)
  const activity = latest && (!request?.at || latest.at >= request.at) ? latest.text : ''
  const labels = [
    [/save_instagram_video/, 'Saving the video on your laptop'],
    [/list_folder/, 'Reading your folder'],
    [/windows_open_location/, 'Opening the folder'],
    [/windows_close/, 'Closing the window'],
    [/read_activity/, 'Checking your activity'],
    [/windows_(inspect|list|screenshot)/, 'Looking at your screen'],
    [/windows_(click|invoke)/, 'Interacting with an app'],
    [/windows_(type|key|set_text)/, 'Entering your command'],
    [/windows_open/, 'Opening an app'],
    [/browser|chrome|playwright/i, 'Working in your browser'],
  ]
  const detail = labels.find(([pattern]) => pattern.test(activity))?.[1] || 'Working on your request'
  return {
    busy, waiting, recording: false, title: request?.text || thread.title,
    message: busy ? waiting ? 'Your approval is needed' : 'Amartya AI is working' : thread.status === 'failed' ? 'Could not complete' : thread.status === 'interrupted' ? 'Work stopped' : 'Finished',
    detail: waiting ? 'Open Amartya AI to respond' : detail,
    pointerLabel: detail, reply: !busy ? last?.text : undefined,
  }
}
module.exports = { taskOverlayState }
