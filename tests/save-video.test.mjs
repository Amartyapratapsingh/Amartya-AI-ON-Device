import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {saveVideo} from '../src/save-video.mjs'

test('local downloads publish only a completed media response', async()=>{
  const directory=await mkdtemp(join(tmpdir(),'amartya-media-'))
  try {
    const signal=new AbortController().signal
    const url='https://video.cdninstagram.com/sample'
    await assert.rejects(saveVideo(url,directory,signal,async()=>new Response('<html>reel page</html>')),/unsupported/)
    await assert.rejects(saveVideo(url,directory,signal,async()=>Response.redirect('https://example.com/test')),/direct HTTPS/)
    assert.deepEqual(await readdir(directory),[])
    const bytes=Buffer.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,1])
    const file=await saveVideo(url,directory,signal,async()=>new Response(bytes))
    assert.deepEqual(await readFile(file),bytes)
    assert.equal((await readdir(directory)).length,1)
  } finally {await rm(directory,{recursive:true})}
})
