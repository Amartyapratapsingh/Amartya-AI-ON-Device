import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { CodexClient } from '../src/codex.mjs'
import { Assistant } from '../src/assistant.mjs'
import { WindowsTools, desktopTools } from '../src/tools.mjs'
import { Store } from '../src/store.mjs'
import { openIntent, quickIntent, powerIntent, runPower, listFolder } from '../src/windows-system.mjs'
import prompts from '../src/voice-question.cjs'

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'personal-ai-test-'))
  const store = new Store(dataDir)
  const client = new EventEmitter()
  client.responses = []
  client.respond = (id, result) => client.responses.push({ id, result })
  client.send = m => client.responses.push(m)
  let count = 0
  client.request = async (method) => {
    if (method === 'thread/start') return { thread: { id: `codex-${++count}` } }
    if (method === 'turn/start') return { turn: { id: `turn-${count}` } }
    return {}
  }
  const desktop = new WindowsTools('.')
  const spoken = []
  const speech = { say: t => spoken.push(t), stop() {} }
  const assistant = new Assistant({ client, store, desktop, speech, dataDir })
  assistant.connected = true; assistant.account = { type: 'chatgpt' }
  return { assistant, client, store, desktop, dataDir, spoken }
}

test('local power requests require a fresh, thread-specific decision and execute once', async () => {
  const { assistant: a, client } = fixture()
  const calls = []
  a.executePower = action => runPower(action, (file, args) => calls.push({ file, args }))
  const id = await a.send({ text: 'Can you please shut down my laptop?' })
  const t = a.thread(id)
  const pending = a.snapshot().approvals
  const q = prompts.voiceQuestion(t, pending)
  assert.match(q.text, /Shut down/)
  assert.equal(prompts.voiceQuestion(a.newThread(), pending), null)
  assert.throws(() => a.answer({ id:q.id, accept:true, approveTask:true }))
  assert.throws(() => a.answer({ id:q.id, accept:true, remember:true }))
  assert.equal(calls.length, 0)
  await a.answer({ id:q.id, accept:true })
  assert.equal(t.status, 'done')
  assert.throws(() => a.answer({ id:q.id, accept:true }))
  assert.deepEqual(calls, [{ file:join(process.env.SystemRoot,'System32','shutdown.exe'), args:['/s','/t','0'] }])
  assert.equal(client.responses.length, 0)
  await a.send({ threadId:id, text:'Restart my PC.' })
  await a.stopAll()
  assert.equal(calls.length, 1)
  await a.send({ threadId:id, text:'reboot' })
  const req = [...a.approvals.values()][0]
  req.expires = 0
  await a.answer({ id:req.id, accept:true })
  assert.equal(calls.length, 1)
  await a.send({ threadId:id, text:'restart' })
  await a.answer({ id:[...a.approvals.keys()][0], accept:true })
  assert.deepEqual(calls[1].args, ['/r','/t','0'])
  for (const text of ['how do I restart?', 'restart Chrome', 'do not shut down', 'shutdown after my download']) assert.equal(powerIntent(text), null)
})

test('folder tool returns ordinary files outside the app workspace, handles pagination and reports errors', async () => {
  const { assistant:a, client, dataDir } = fixture()
  for (let n=0; n<67; n++) writeFileSync(join(dataDir,'sample '+n+'.txt'), String(n))
  const id = await a.send({text:'List my files'})
  const call = {id:12, method:'item/tool/call', params:{threadId:a.thread(id).codexId, tool:'list_folder', arguments:{path:dataDir}}}
  await a.serverRequest(call)
  const result = client.responses.at(-1).result
  assert.equal(result.success,true)
  const first = JSON.parse(result.contentItems[0].text)
  assert.equal(first.entries.length,60)
  const second = await listFolder(dataDir,first.nextOffset)
  const all = [...first.entries,...second.entries]
  assert.equal(all.filter(e=>e.name.startsWith('sample ') && e.kind==='file').length,67)
  assert.equal(second.nextOffset,null)
  await assert.rejects(listFolder('relative'))
  await assert.rejects(listFolder(dataDir,-1))
  await assert.rejects(listFolder(join(dataDir,'absent')))
})

test('JSON-RPC correlates responses out of order and surfaces errors', async () => {
  const c = new CodexClient({ root: '.', dataDir: '.' })
  c.child = { stdin: new PassThrough() }
  const a = c.request('one'), b = c.request('two')
  c.receive({ id: 2, result: 'second' }); c.receive({ id: 1, result: 'first' })
  assert.equal(await a, 'first'); assert.equal(await b, 'second')
  const bad = c.request('bad')
  c.receive({ id: 3, error: { message: 'denied' } })
  await assert.rejects(bad, /denied/)
  assert.equal(c.pending.size, 0)
})
test('JSON-RPC timeout removes pending request and late replies are ignored', async () => {
  const c = new CodexClient({ root: '.', dataDir: '.' }); c.child = { stdin: new PassThrough() }
  await assert.rejects(c.request('slow', {}, 5), /outcome may be unknown/)
  c.receive({ id: 1, result: 'late' }); assert.equal(c.pending.size, 0)
})
test('turn streams assemble without duplicating final reply, and failed work is never spoken as success', async () => {
  const { assistant: a, spoken } = fixture()
  const id = await a.send({ text: 'Test only' }); const t = a.thread(id)
  a.notification({ method: 'item/agentMessage/delta', params: { threadId: t.codexId, itemId: 'm', delta: 'Hello' } })
  a.notification({ method: 'item/completed', params: { threadId: t.codexId, item: { type: 'agentMessage', id: 'm', text: 'Hello there' } } })
  a.notification({ method: 'turn/completed', params: { threadId: t.codexId, turn: { status: 'failed', error: { message: 'Disconnected' } } } })
  assert.equal(t.messages.filter(m => m.role === 'assistant').length, 1)
  assert.equal(t.status, 'failed'); assert.deepEqual(spoken, [])
})
test('stop during thread creation prevents a later turn from starting', async () => {
  const { assistant: a, client } = fixture()
  let resolveThread, turns = 0
  client.request = (method) => method === 'thread/start' ? new Promise(r => { resolveThread = r }) : (turns++, Promise.resolve({}))
  const sending = a.send({ text: 'Test' })
  await a.stopAll()
  resolveThread({ thread: { id: 'late' } })
  await assert.rejects(sending, /Stopped by user/)
  assert.equal(turns, 0)
})
test('duplicate send into a busy thread is rejected', async () => {
  const { assistant: a } = fixture(); const id = await a.send({ text: 'First' })
  await assert.rejects(a.send({ threadId: id, text: 'Second' }), /busy/)
})
test('desktop tools enforce exclusive task ownership and fresh screenshot coordinates', async () => {
  const tools = new WindowsTools('.')
  tools.run = async () => ({ width: 100, height: 100, bounds: [0, 0, 100, 100], image: 'data:image/png;base64,test' })
  const shot = await tools.execute('windows_screenshot', { hwnd: '1' }, 'a')
  const { captureId } = JSON.parse(shot.contentItems[0].text)
  await assert.rejects(tools.execute('windows_click', { captureId, x: 1, y: 1 }, 'b'), /Another task/)
  await assert.rejects(tools.execute('windows_click', { captureId, x: 101, y: 1 }, 'a'), /outside/)
  tools.captures.get(captureId).at = Date.now() - 31000
  await assert.rejects(tools.execute('windows_click', { captureId, x: 1, y: 1 }, 'a'), /expired/)
  tools.stop(); assert.equal(tools.owner, null); assert.equal(tools.captures.size, 0)
})
test('stopped tasks cannot execute late tool requests', async () => {
  const { assistant: a, client, desktop } = fixture()
  const id = await a.send({ text: 'Test' }); const t = a.thread(id)
  let ran = false; desktop.execute = async () => { ran = true }
  await a.stopAll()
  await a.serverRequest({ id: 99, method: 'item/tool/call', params: { threadId: t.codexId, tool: 'windows_list', arguments: {} } })
  assert.equal(ran, false); assert.equal(client.responses.at(-1).result.success, false)
})
test('background work reports into its parent without blocking the main conversation', async () => {
  const { assistant: a, client } = fixture()
  const parentId = await a.send({ text: 'Research' }); const parent = a.thread(parentId)
  await a.serverRequest({ id: 12, method: 'item/tool/call', params: { threadId: parent.codexId, tool: 'start_task', arguments: { title: 'Worker', instructions: 'Do test work' } } })
  const worker = a.store.state.threads.find(t => t.parentId)
  a.notification({ method: 'item/completed', params: { threadId: worker.codexId, item: { type: 'agentMessage', id: 'done', text: 'Done.' } } })
  a.notification({ method: 'turn/completed', params: { threadId: worker.codexId, turn: { status: 'completed' } } })
  assert.ok(parent.messages.some(m => m.taskId === worker.id))
  assert.equal(client.responses.at(-1).result.success, true)
})
test('approval is sent only after an explicit answer and unknown requests fail closed', async () => {
  const { assistant: a, client } = fixture()
  await a.serverRequest({ id: 'permission-1', method: 'item/commandExecution/requestApproval', params: { command: 'test' } })
  assert.equal(client.responses.length, 0)
  a.answer({ id: 'permission-1', accept: false })
  assert.deepEqual(client.responses[0].result, { decision: 'decline' })
  await a.serverRequest({ id: 'unknown', method: 'unknown/request', params: {} })
  assert.equal(client.responses.at(-1).error.code, -32601)
})
test('always approve applies only to identical requests in the same conversation', async () => {
  const { assistant: a, client } = fixture()
  const first = a.thread(await a.send({ text: 'test first thread' }))
  const second = a.thread(await a.send({ text: 'test second thread' }))
  const request = (id, thread, command, cwd = 'C:/work') => a.serverRequest({
    id, method: 'item/commandExecution/requestApproval', params: { threadId: thread.codexId, itemId: id, cwd, command }
  })
  await request(1, first, 'read report')
  a.answer({ id: 1, accept: true, remember: true })
  await request(2, first, 'read report')
  assert.deepEqual(client.responses.at(-1), { id: 2, result: { decision: 'accept' } })
  await request(3, second, 'read report')
  await request(4, first, 'read another file')
  await request(5, first, 'read report', 'D:/other')
  assert.deepEqual([...a.approvals.keys()], [3, 4, 5])
  a.answer({ id: 4, accept: false })
  assert.equal(first.status, 'waiting')
  assert.equal(client.responses.at(-1).result.decision, 'decline')
})
test('history persists atomically and running tasks are marked interrupted on restart', () => {
  const { store, dataDir } = fixture()
  store.state.threads = [{ id: 'test', status: 'running', turnId: 't' }]; store.save()
  const reloaded = new Store(dataDir)
  assert.equal(reloaded.state.threads[0].status, 'interrupted')
  assert.equal(reloaded.state.threads[0].turnId, null)
  writeFileSync(join(dataDir, 'state.json'), '{bad')
  assert.throws(() => new Store(dataDir))
  assert.equal(readFileSync(join(dataDir, 'state.json'), 'utf8'), '{bad')
})
test('tool definitions match the installed Codex function spec shape', () => {
  for (const tool of desktopTools) {
    assert.equal(tool.type, 'function')
    assert.match(tool.name, /^[a-z_]+$/)
    assert.equal(tool.inputSchema.additionalProperties, false)
  }
})

test('close-window tool preserves the selected identity and shares desktop ownership checks', async () => {
  const desktop = new WindowsTools('.')
  let sent
  desktop.run = async payload => { sent = payload; return { closeRequested: true, windowClosed: true } }
  const target = { hwnd: '123', pid: 456, process: 'ChatGPT' }
  const result = await desktop.execute('windows_close', target, 'owner')
  assert.deepEqual(sent, { action: 'windows_close', ...target })
  assert.equal(JSON.parse(result.contentItems[0].text).windowClosed, true)
  await assert.rejects(desktop.execute('windows_close', target, 'other'), /owns the desktop/)
})

test('older Codex conversations receive the close tool without losing visible history', async () => {
  const { assistant: a, client } = fixture()
  const t = a.newThread()
  t.codexId = 'legacy-session'
  t.messages = [{ role: 'user', text: 'Earlier request' }, { role: 'assistant', text: 'Earlier reply' }]
  let request
  client.request = async (method, params) => { request = { method, params }; return { thread: { id: 'upgraded-session' } } }
  await a.load(t)
  assert.equal(request.method, 'thread/start')
  assert.ok(request.params.dynamicTools.some(tool => tool.name === 'windows_close'))
  assert.match(request.params.developerInstructions, /Earlier reply/)
  assert.equal(t.messages.length, 2)
  assert.equal(t.codexId, 'upgraded-session')
  assert.deepEqual(t.previousSessionIds, ['legacy-session'])
  a.loaded.clear() // Opened but never used: the provider has not saved it, so start again with the context.
  await a.load(t)
  assert.equal(request.method, 'thread/start')
  assert.match(request.params.developerInstructions, /Earlier reply/)
  assert.deepEqual(t.previousSessionIds, ['legacy-session'])
  a.loaded.clear(); t.sessionUsed = true
  await a.load(t)
  assert.equal(request.method, 'thread/resume')
})

test('one explicit task approval covers command and file requests only in that turn', async () => {
  const {assistant:a, client}=fixture()
  const t=a.thread(await a.send({text:'Organize the files'}))
  const request=(id,method,params={})=>a.serverRequest({id,method,params:{threadId:t.codexId,turnId:t.turnId,...params}})
  await request(1,'item/commandExecution/requestApproval',{command:'first'})
  await request(2,'item/fileChange/requestApproval')
  a.answer({id:1,accept:true,approveTask:true})
  assert.equal(a.approvals.size,0)
  await request(3,'item/commandExecution/requestApproval',{command:'second'})
  assert.equal(client.responses.at(-1).result.decision,'accept')
  await request(4,'item/permissions/requestApproval',{permissions:{network:{enabled:true}}})
  assert.ok(a.approvals.has(4))
  a.answer({id:4,accept:false})
  a.notification({method:'turn/completed',params:{threadId:t.codexId,turn:{id:t.turnId,status:'completed'}}})
  await a.send({threadId:t.id,text:'Another task'})
  await request(5,'item/commandExecution/requestApproval',{command:'first'})
  assert.ok(a.approvals.has(5))
})

test('simple launch is executed locally without a provider turn', async () => {
  const {assistant:a,client}=fixture()
  a.account=null; a.connected=false
  client.request=()=>{throw Error('Unexpected provider call')}
  a.desktop.execute=async (tool,args)=>{
    assert.equal(tool,'windows_open');assert.deepEqual(args,{app:'chrome'})
    return {contentItems:[{text:JSON.stringify({foregroundVerified:true})}]}
  }
  const t=a.thread(await a.send({text:'Open the Chrome browser.'}))
  assert.equal(t.status,'done')
  assert.equal(t.messages.at(-1).text,'Chrome is open.')
})

test('plain open commands run at once; anything not fully understood goes to the assistant', async () => {
  const reels = 'https://www.instagram.com/reels/'
  for (const text of ['open chrome and open instagram in that and watch reels', 'Open Chrome, open Instagram and watch reels.', 'can you open instagram reels in chrome please', 'watch reels on instagram'])
    assert.equal(openIntent(text)?.url, reels, text)
  assert.deepEqual(openIntent('Open the Chrome browser.'), { app: 'chrome' })
  assert.equal(openIntent('open file explorer').app, 'explorer')
  assert.equal(openIntent('open youtube in edge').app, 'edge')
  for (const text of ['open instagram and message Rahul', 'open instagram and open youtube', 'open the instagram app', 'open chrome and open notepad', 'open notepad in chrome', 'watch netflix', 'do not open chrome', 'open constructor', 'open my bank website', 'how do I open chrome'])
    assert.equal(openIntent(text), null, text)
  const {assistant:a,client}=fixture()
  client.request=()=>{throw Error('Unexpected provider call')}
  a.desktop.execute=async (tool,args)=>{
    assert.deepEqual([tool,args],['windows_open',{app:'chrome',url:reels}])
    return {contentItems:[{text:JSON.stringify({foregroundVerified:true})}]}
  }
  const t=a.thread(await a.send({text:'open chrome and open instagram in that and watch reels'}))
  assert.equal(t.messages.at(-1).text,'Opening Instagram Reels in Chrome.')
})

test('searches open directly', () => {
  assert.equal(openIntent('search lofi music on youtube').url, 'https://www.youtube.com/results?search_query=lofi%20music')
  assert.equal(openIntent('open youtube and search for arijit singh songs').url, 'https://www.youtube.com/results?search_query=arijit%20singh%20songs')
  assert.equal(openIntent('open chrome and search google for cheap flights').app, 'chrome')
  for (const text of ['search lofi music', 'search it on youtube', 'search lofi on youtube and play the first one', 'open instagram and search rahul', 'open notepad and search youtube for x', 'search shoes on amazon'])
    assert.equal(openIntent(text), null, text)
})

test('quick follow-ups act only on the expected page, otherwise the assistant takes over', async () => {
  const run = async (text, screen) => {
    const {assistant:a,client}=fixture(), steps=[]; let turns=0
    const request=client.request; client.request=(method,params)=>{ if(method==='turn/start')turns++; return request(method,params) }
    a.desktop.fast={available:true,stop(){}}
    a.desktop.execute=async (tool,args)=>{ if(tool==='desktop_steps')steps.push(args.steps[0].keys||args.steps[0].direction); return {success:true,contentItems:[{text:screen}]} }
    const t=a.thread(await a.send({text})); return {steps,turns,status:t.status}
  }
  const reels='WIN: "Instagram - Google Chrome" (chrome.exe)\ne1 doc #RootWebArea val="https://www.instagram.com/reels/abc/" *FOCUS*'
  const video='WIN: "Song - YouTube" (chrome.exe)\ne1 doc "Song" val="https://www.youtube.com/watch?v=1"'
  assert.deepEqual(await run('Next reel.',reels),{steps:['down'],turns:0,status:'done'})
  assert.deepEqual(await run('pause',video),{steps:['k'],turns:0,status:'done'})
  assert.deepEqual(await run('scroll down please',video),{steps:['down'],turns:0,status:'done'})
  assert.equal((await run('pause',reels)).turns,1)
  assert.deepEqual((await run('pause',video+'\ne2 edit "Search" *FOCUS*')).steps,[]) // Never type "k" into a field.
  for (const text of ['pause my download','scroll down and like it','next']) assert.equal(quickIntent(text),null,text)
})

test('today’s conversation opens early once, and an unused one is not resumed after a restart', async () => {
  const {assistant:a,client}=fixture(), calls=[]
  const request=client.request; client.request=(method,params)=>{calls.push(method);return request(method,params)}
  a.prewarm(); a.prewarm()
  const t=a.dailyThread()
  await a.load(t)
  assert.deepEqual(calls,['thread/start'])
  a.loaded.clear() // As after a restart, before the provider ever ran a turn.
  await a.send({threadId:t.id,text:'Hello'})
  assert.deepEqual(calls,['thread/start','thread/start','turn/start'])
  a.loaded.clear(); await a.load(t); assert.equal(calls.at(-1),'thread/resume')
})

test('offline power confirmation survives a provider disconnect and rejects without executing', async () => {
  const {assistant:a,client}=fixture()
  a.account=null; a.connected=false
  a.executePower=()=>assert.fail('Rejected power requests must not execute')
  const t=a.thread(await a.send({text:'restart my PC'}))
  const [id]=a.approvals.keys()
  client.emit('disconnected')
  assert.equal(t.status,'waiting')
  await a.answer({id,accept:false})
  assert.equal(t.messages[0].outcome,'interrupted')
  await assert.rejects(a.send({text:'Write a poem'}),/subscription/)
})

test('recap recovery matches exact provider reply IDs and preserves unknown and previously recorded outcomes',async()=>{
  const {assistant:a,client}=fixture()
  const thread=a.newThread()
  thread.codexId='remote'
  thread.messages=[
    {role:'user',text:'First',at:10},{role:'assistant',id:'r1',text:'Result'},
    {role:'user',text:'Second',at:20},{role:'assistant',id:'r2',text:'Partial'},
    {role:'user',text:'Third',at:30,outcome:'interrupted'},{role:'assistant',id:'r3',text:'Partial'}
  ]
  client.request=async()=>({thread:{turns:[{status:'completed',items:['r1','r3'].map(id=>({type:'agentMessage',id}))}]}})
  assert.equal(await a.recoverJournal(),1)
  assert.deepEqual(thread.messages.filter(m=>m.role==='user').map(m=>m.outcome),['done',undefined,'interrupted'])
  assert.equal(await a.recoverJournal(),0)
})

test('automatic ChatGPT turns use the available fast model and keep explicit model choices',async()=>{
  const {assistant,client,store}=fixture()
  assistant.models=[{model:'gpt-6.2-sol'}]
  const calls=[]
  const request=client.request
  client.request=(method,params)=>{calls.push({method,params});return request(method,params)}
  await assistant.send({text:'What is seven times eight?'})
  const turn=calls.find(call=>call.method==='turn/start').params
  assert.equal(turn.model,'gpt-6.2-sol')
  assert.equal(turn.effort,'low')
  assert.equal(calls.find(call=>call.method==='thread/start').params.model,turn.model)
  assert.equal(assistant.requestModel({provider:'claude'}),'')
  assistant.models=[{model:'gpt-6.2-sol'},{model:'gpt-6.1-terra'}]
  assert.equal(assistant.requestModel({provider:'chatgpt'}),'gpt-6.1-terra')
  assert.equal(assistant.requestModel({provider:'chatgpt',parentId:'x'}),'gpt-6.2-sol')
  assistant.models=[]
  assert.equal(assistant.requestModel('chatgpt'),'')
  store.state.settings.model='selected-model'
  assert.equal(assistant.requestModel('chatgpt'),'selected-model')
})

test('polite single app launches bypass the model and compound requests still use it',async()=>{
  const {assistant,client,desktop}=fixture()
  const opened=[]
  desktop.execute=async (_tool,args)=>{opened.push(args.app);return {contentItems:[{text:'{"foregroundVerified":true}'}]}}
  const calls=[]
  const request=client.request
  client.request=(method,params)=>{calls.push(method);return request(method,params)}
  await assistant.send({text:'Can you please open Chrome for me?'})
  assert.deepEqual(opened,['chrome'])
  assert.deepEqual(calls,[])
  await assistant.send({text:'Can you open Chrome and search for geometry?'})
  assert.ok(calls.includes('turn/start'))
})
