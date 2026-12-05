import test from 'node:test'
import assert from 'node:assert/strict'
import {LiveTranscript} from '../src/deepgram-live.mjs'
class Socket {
  readyState = 0
  sent = []
  send(value) { this.sent.push(value) }
  open() { this.readyState=1; this.onopen() }
  close() { this.readyState=3 }
  result(words,final) { this.onmessage({data:JSON.stringify({type:'Results',is_final:final,channel:{alternatives:[{transcript:words}]}})}) }
}
test('streams buffered and live PCM in order and submits only complete final segments',async()=>{
  const live=new LiveTranscript('fixture',Socket), socket=live.socket
  live.write(new Int16Array([1])); socket.open(); live.write(new Int16Array([2]))
  socket.result('open the',false); socket.result('open',true)
  const result=live.finish()
  assert.deepEqual(socket.sent,[new Int16Array([1]),new Int16Array([2]),'{"type":"CloseStream"}'])
  socket.result('Chrome',true);socket.onmessage({data:'{"type":"Metadata"}'})
  assert.equal(await result,'open Chrome')
})
test('an interrupted stream discards partial words and requests batch recovery',async()=>{
  const live=new LiveTranscript('fixture',Socket);live.socket.open();live.socket.result('partial',true)
  live.socket.onclose({code:1006});assert.equal(await live.finish(),null)
})
test('a short command can finish before the socket connects',async()=>{
  const live=new LiveTranscript('fixture',Socket);live.write(new Int16Array([3]))
  const result=live.finish();live.socket.open();live.socket.result('yes',true);live.socket.onclose({code:1000})
  assert.equal(await result,'yes')
})
