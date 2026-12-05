import test from 'node:test'
import assert from 'node:assert/strict'
import '../app/voice-endpoint.js'
import questions from '../src/voice-question.cjs'
import greetings from '../src/voice-greeting.cjs'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

test('the 90-second limit delivers the recorded samples, including the first and last words', () => {
  let result
  const ctx={window:{addEventListener(){},amarVoice:{invoke(_a,p){result=p;return Promise.resolve()}}},document:{body:{style:{removeProperty(){},setProperty(){}}}},VoiceEndpoint,Int16Array,Float32Array}
  vm.createContext(ctx)
  vm.runInContext(readFileSync('app/voice-capture.js','utf8'),ctx)
  vm.runInContext("capture={id:2,chunks:[],length:0,endpoint:new VoiceEndpoint()}; const pcm=new Int16Array(320).fill(1200); const samples=Float32Array.from(pcm,n=>n/32768);while(capture) appendSamples(capture,samples,pcm)",ctx)
  assert.equal(result.reason,'limit')
  assert.ok(result.pcm.length>=90*16000)
  assert.equal(result.pcm[0],1200);assert.equal(result.pcm.at(-1),1200)
})

test('approval remembers action scope across reworded explanations and reordered object keys',()=>{
  const key=params=>questions.approvalPrompt({method:'item/commandExecution/requestApproval',params:{threadId:'t',command:'show file',...params}}).rule
  const a=key({reason:'Read it',cwd:'A',additionalPermissions:{a:1,b:2}})
  assert.equal(a,key({additionalPermissions:{b:2,a:1},cwd:'A',reason:'Inspect it'}))
  assert.notEqual(a,key({cwd:'B',additionalPermissions:{a:1,b:2}}))
  assert.notEqual(a,key({cwd:'A',additionalPermissions:{a:1,b:3}}))
})

test('a new local day gets a time-aware opening and consecutive invitations differ', () => {
  const morning = new Date(2026, 10, 29, 9)
  const first = greetings.wakeGreeting({}, morning, () => 0)
  const second = greetings.wakeGreeting(first.memory, morning, () => 0)
  assert.match(first.text, /Good morning.*your morning/)
  assert.doesNotMatch(second.text, /your morning/)
  assert.notEqual(first.memory.invitation, second.memory.invitation)
  assert.match(greetings.wakeGreeting(second.memory, new Date(2026, 10, 30, 18), () => 0).text, /Good evening/)
})

test('successful statements invite another task and failures do not', () => {
  const thread = { id: 'a', status: 'done', messages: [{ role: 'assistant', id: 'm', text: 'Chrome is open.' }] }
  assert.equal(questions.voiceQuestion(thread, []).kind, 'next-task')
  thread.status = 'failed'
  assert.equal(questions.voiceQuestion(thread, []), null)
})

function feed(endpoint, duration, level) {
  const frame = new Float32Array(320).fill(level)
  for (let n = 0; n < Math.ceil(duration / 0.02); n++) {
    const result = endpoint.update(frame, 16000)
    if (result) return result
  }
}
test('wait for speech, retain a thinking pause, then submit after trailing silence', () => {
  const e = new VoiceEndpoint()
  assert.equal(feed(e, 2, 0.001), undefined)
  feed(e, 0.2, 0.03)
  assert.equal(feed(e, 1.1, 0.001), undefined)
  feed(e, 0.3, 0.03)
  assert.equal(feed(e, 1.6, 0.001), undefined)
  assert.equal(feed(e, 0.6, 0.001), 'finish')
})
test('a brief permission answer finishes promptly', () => {
  const e = new VoiceEndpoint(true)
  feed(e, 0.25, 0.05)
  assert.equal(feed(e, 1.05, 0), 'finish')
})
test('room tone and one isolated click time out without submitting', () => {
  const e = new VoiceEndpoint()
  feed(e, 0.02, 0.5)
  assert.equal(feed(e, 12.1, 0.001), 'empty')
})
test('bind questions to the last assistant reply or a single request on this thread', () => {
  const thread = { id: 'local', codexId: 'remote', status: 'done', messages: [{ id: '1', role: 'assistant', text: 'Did you mean Chrome?' }] }
  assert.equal(questions.voiceQuestion(thread, []).kind, 'conversation')
  thread.messages.push({ role: 'user', text: 'Yes' })
  assert.equal(questions.voiceQuestion(thread, []), null)
  thread.status = 'waiting'
  const request = { id: 1, method: 'tool/requestUserInput', params: { threadId: 'remote', questions: [{ id: 'app', question: 'Which app?', options: [{ label: 'Chrome' }] }] } }
  assert.deepEqual(questions.voiceQuestion(thread, [request]).choices, ['Chrome'])
  assert.equal(questions.voiceQuestion(thread, [request, request]), null)
  request.params.questions[0].isSecret = true
  assert.equal(questions.voiceQuestion(thread, [request]), null)
})
test('an ambiguous or corrected answer never grants an approval', () => {
  assert.equal(questions.approvalDecision('Yes.'), true)
  assert.equal(questions.approvalDecision('No thanks!'), false)
  for (const words of ['', 'yesterday', 'yes, but open Chrome', 'No, I meant Chrome']) assert.equal(questions.approvalDecision(words), null)
})

test('Deepgram capture sends frames while speaking and flushes audio before submitting once', () => {
  const events = []
  const ctx = {
    VoiceEndpoint, Int16Array, Float32Array,
    window: { addEventListener(){}, amarVoice:{invoke(action,payload){events.push({action,payload});return Promise.resolve()}} },
    document:{body:{style:{removeProperty(){},setProperty(){}}}},
  }
  vm.createContext(ctx)
  vm.runInContext(readFileSync('app/voice-capture.js','utf8'),ctx)
  vm.runInContext(`
    capture={id:9,fast:true,sent:0,pending:0,chunks:[],length:0,endpoint:new VoiceEndpoint(false,true)}
    function frame(level) {
      const pcm=new Int16Array(320).fill(level)
      appendSamples(capture,Float32Array.from(pcm,n=>n/32768),pcm)
    }
    for(let i=0;i<55;i++) frame(0)
  `,ctx)
  assert.equal(events.length,0)
  vm.runInContext('for(let i=0;i<25;i++) frame(4000)',ctx)
  assert.ok(events.some(e=>e.action==='audio-frame'))
  assert.ok(events.every(e=>e.action!=='captured'))
  vm.runInContext('while(capture) frame(0)',ctx)
  assert.equal(events.at(-1).action,'captured')
  assert.equal(events.at(-1).payload.reason,'finish')
  assert.equal(events.filter(e=>e.action==='captured').length,1)
  const frames=events.filter(e=>e.action==='audio-frame')
  assert.equal(frames.flatMap(e=>Array.from(e.payload.pcm)).filter(n=>n===4000).length,25*320)
})
