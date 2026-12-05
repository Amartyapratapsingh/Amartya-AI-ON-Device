function taskApprovalKey({ method, params }) {
  if (!params.threadId || !params.turnId || params.additionalPermissions || params.networkApprovalContext || params.grantRoot) return null
  if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) return null
  return JSON.stringify([params.threadId, params.turnId])
}
function approvalPrompt({ method, params }) {
  if (method === 'local/power') return { kind: 'approval', text: params.reason, reply: params.reason, rule: null }
  if (method === 'mcpServer/elicitation/request') {
    const schema = params.requestedSchema
    const simpleForm = params.mode !== 'url' && schema?.type === 'object' &&
      Object.keys(schema).every(k => ['type', 'properties', 'required', 'additionalProperties', '$schema', 'title', 'description'].includes(k)) &&
      !Object.keys(schema.properties || {}).length && !schema.required?.length
    if (!simpleForm && params.mode !== 'url') return null
    const reply = [params.serverName, params.message, params.url].filter(Boolean).join('\n')
    return { kind: 'approval', text: 'Review the service request on screen. Approve or reject?', reply, rule: null }
  }
  const types = {
    'item/commandExecution/requestApproval': 'Run a command',
    'item/fileChange/requestApproval': 'Allow a file change',
    'item/permissions/requestApproval': 'Grant permissions',
  }
  const title = types[method]
  if (!title) return null
  const { threadId, turnId, itemId, approvalId, ...details } = params
  const lines = Object.entries(details).filter(([, v]) => v != null).map(([name, value]) =>
    name + ': ' + (typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
  const reply = [title, ...lines].join('\n')
  const repeatable = (method === 'item/commandExecution/requestApproval' && typeof params.command === 'string' && params.command.trim()) ||
    (method === 'item/permissions/requestApproval' && params.permissions && Object.keys(params.permissions).length > 0)
  const { reason, ...action } = details
  // Explanatory text may vary. Keep every action and permission field, including unknown fields.
  const rule = repeatable && threadId ? JSON.stringify([threadId, method, action], (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v) : null
  const text = title + '? ' + String(params.reason || params.command || 'Review the details on screen.').slice(0, 180) +
    (rule ? ' Approve, reject, or always approve this exact request in this conversation?' : ' Approve or reject?')
  const canApproveTask = !!taskApprovalKey({ method, params })
  return { kind: 'approval', text: canApproveTask ? title + '? Say approve, reject, or approve task to allow commands and file changes for this task.' : text, reply, rule, canApproveTask }
}
function voiceQuestion(thread, approvals) {
  if (!thread) return null
  if (thread.status === 'waiting') {
    const requests = approvals.filter(r => r.method === 'local/power' ? r.localThreadId === thread.id : r.params.threadId === thread.codexId)
    if (!requests.length || (requests.length > 1 && !approvalPrompt(requests[0]))) return null
    const { id, method, params } = requests[0]
    const key = JSON.stringify([thread.id, 'request', id])
    if (method.endsWith('/requestUserInput') && params.questions?.length === 1) {
      const q = params.questions[0]
      if (q.isSecret || !q.question) return null
      const choices = (q.options || []).map(o => o.label)
      return { key, id, kind: 'input', questionId: q.id, choices, text: [q.question, choices.join(' or ')].filter(Boolean).join(' ') }
    }
    const prompt = approvalPrompt(requests[0])
    if (prompt) return { key, id, ...prompt }
  }
  const last = thread.messages.at(-1)
  if (thread.status === 'done' && last?.role === 'assistant' && /[?？][\s"'”’)*]*$/u.test(last.text))
    return { key: JSON.stringify([thread.id, 'reply', last.id]), kind: 'conversation', text: last.text }
  if (thread.status === 'done' && last?.role === 'assistant')
    return { key: JSON.stringify([thread.id, 'next', last.id]), kind: 'next-task', text: "What's next, sir?", reply: last.text + "\n\nWhat's next, sir?" }
  return null
}
function approvalDecision(text) {
  const normalized = text.trim().toLowerCase().replace(/[.!?]+$/, '').trim()
  if (['yes', 'yes please', 'allow once', 'approve'].includes(normalized)) return true
  if (['no', 'no thanks', 'reject', 'decline', 'cancel'].includes(normalized)) return false
  return null
}
module.exports = { voiceQuestion, approvalDecision, approvalPrompt, taskApprovalKey }
