import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { WakeWord } from '../src/wake-word.mjs'
function fixture() {
 const child = new EventEmitter(); child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => child.emit('close', 0)
 child.stdin.on('finish', () => setImmediate(() => child.emit('close', 0)))
 let starts = 0
 const wake = new WakeWord('.', () => { starts++; return child })
 return { wake, child, starts: () => starts }
}
test('only wake-session audio is forwarded, in order, across panel startup and cancellation',async()=>{
 const {wake,child}=fixture();const frames=[]
 wake.start();child.stdout.write('ready\npcm:AQIAAA==\nwake\npcm:AQAAAA==\n')
 wake.streamTo(pcm=>frames.push(...pcm));child.stdout.write('pcm:AgAAAA==\n')
 await wake.stop();child.stdout.write('pcm:AwAAAA==\n')
 assert.deepEqual(frames,[1,0,2,0])
})
test('wake listener accepts one activation only after ready and ignores late events after stop', async () => {
 const {wake,child}=fixture(); let activations=0;wake.on('wake',()=>activations++)
 wake.start(); child.stdout.write('wake\n');assert.equal(activations,0)
 child.stdout.write('ready\nwake\nwake\n');assert.equal(activations,1)
 await wake.stop();child.stdout.write('wake\n');assert.equal(activations,1);assert.equal(wake.child,null)
})
test('wake errors do not cause a microphone restart loop', async () => {
 const {wake,child,starts}=fixture();wake.start();child.stdout.write('error\n');await wake.stop()
 wake.start();assert.equal(starts(),1);assert.equal(wake.status,'error');wake.reset();assert.equal(wake.failed,false)
})
test('a wake helper that exits unexpectedly is retried after backoff', async () => {
 const {wake,child,starts}=fixture()
 wake.start(); child.stdout.write('ready\n'); child.emit('close', 1)
 await wake.stop()
 wake.start(); assert.equal(starts(),1)
 wake.retryAt = Date.now() - 1
 wake.start(); assert.equal(starts(),2)
 child.stdout.write('ready\n'); assert.equal(wake.status,'listening')
 await wake.stop()
})
test('dictation can start once the wake helper releases the microphone, before process exit', async () => {
 const child = new EventEmitter()
 child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {}
 const wake = new WakeWord('.', () => child)
 let activations = 0
 wake.on('wake', () => activations++)
 wake.start()
 child.stdout.write('ready\n')
 const stopped = wake.stop()
 child.stdout.write('wake\nreleased\n')
 await stopped
 assert.equal(activations, 0)
 child.emit('close', 0)
})
