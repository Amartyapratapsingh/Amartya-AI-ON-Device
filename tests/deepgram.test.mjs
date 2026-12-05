import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeepgramVoice } from '../src/deepgram.mjs'
import { Speech } from '../src/speech.mjs'

test('voice connection checks both endpoints before replacing a saved key', async () => {
  const dir = mkdtempSync(join(tmpdir(),'speech-test-'))
  const storage = { isEncryptionAvailable:()=>true, encryptString:v=>Buffer.from(v), decryptString:b=>b.toString() }
  const calls = []
  let deny = false
  const request = async (url,opts) => {
    calls.push({url,opts})
    if (url.includes('/speak?')) return new Response(new Uint8Array([1,0,2,0]))
    assert.deepEqual([...opts.body],[1,0,2,0])
    return deny ? new Response(null,{status:403}) : Response.json({results:{channels:[{alternatives:[{transcript:'Voice connected.'}]}]}})
  }
  const v = new DeepgramVoice(dir,storage,request)
  await v.connect('example-test-credential')
  assert.equal(calls.length,2)
  assert.equal(new URL(calls[0].url).searchParams.get('model'),'aura-2-orion-en')
  assert.equal(calls[0].opts.headers.Authorization,'Token example-test-credential')
  deny = true
  await assert.rejects(v.connect('second-test-credential'),/403/)
  assert.equal(new DeepgramVoice(dir,storage).key,'example-test-credential')
  v.disconnect()
  assert.equal(new DeepgramVoice(dir,storage).key,'')
})

test('stop cancels pending cloud speech and suppresses fallback and queued replies', async () => {
  let signal
  const cloud={enabled:()=>true, speak:(_text,s)=>new Promise((_resolve,reject)=>{signal=s;s.addEventListener('abort',()=>reject(Error()))}),notice:()=>assert.fail()}
  const s=new Speech('.',cloud)
  s.say('First');s.say('Second');s.stop()
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(signal.aborted);assert.equal(s.child,null);assert.equal(s.queue.length,0)
})

test('saved speech survives successful and failed requests, local mode and a temporarily locked profile', async () => {
  const dir = mkdtempSync(join(tmpdir(),'speech-persistence-'))
  let locked = false
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
    decryptString: bytes => {
      if (locked) throw Error('Locked')
      return bytes.toString()
    },
  }
  let offline = false
  const request = async url => {
    if (offline) throw Error('Offline')
    return url.includes('/speak?') ? new Response(new Uint8Array([1,0])) :
      Response.json({results:{channels:[{alternatives:[{transcript:'Ready'}]}]}})
  }
  const voice = new DeepgramVoice(dir,storage,request)
  await voice.connect('fixture-stored-credential')
  const saved = readFileSync(voice.file)
  assert.equal(await voice.transcribe(await voice.synthesize('Ready')), 'Ready')
  offline = true
  await assert.rejects(voice.synthesize('Ready'), /Offline/)
  assert.equal(voice.status(true).connected, true)
  locked = true
  const restarted = new DeepgramVoice(dir,storage,request)
  assert.deepEqual(restarted.status(true), {connected:false,loadError:true,useLocal:true})
  locked = false
  assert.deepEqual(restarted.status(), {connected:true,loadError:false,useLocal:false})
  assert.deepEqual(readFileSync(voice.file), saved)
  restarted.disconnect()
  assert.equal(new DeepgramVoice(dir,storage).status().connected, false)
})

test('removing a key during verification prevents a late save', async () => {
  const storage = {isEncryptionAvailable:()=>true, encryptString:Buffer.from, decryptString:b=>b.toString()}
  let finish
  const voice = new DeepgramVoice(mkdtempSync(join(tmpdir(),'speech-remove-')),storage)
  voice.synthesize = () => new Promise(resolve => { finish = resolve })
  voice.transcribe = async () => 'Ready'
  const pending = voice.connect('fixture-stored-credential')
  voice.disconnect()
  finish(new Int16Array([1]))
  await assert.rejects(pending, /settings have changed/)
  assert.throws(() => readFileSync(voice.file), {code:'ENOENT'})
})
