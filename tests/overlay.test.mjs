import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { taskOverlayState } = createRequire(import.meta.url)('../src/overlay-state.cjs')
const thread = { title: 'Open my browser', messages: [], activity: [] }
test('working indicator follows real task lifecycle and never labels failures as finished', () => {
  for (const status of ['starting', 'running']) assert.equal(taskOverlayState({ ...thread, status }).busy, true)
  const waiting = taskOverlayState({ ...thread, status: 'waiting' })
  assert.equal(waiting.waiting, true)
  assert.equal(waiting.detail, 'Open Amartya AI to respond')
  for (const [status, message] of [['failed', 'Could not complete'], ['interrupted', 'Work stopped'], ['done', 'Finished']]) {
    const state = taskOverlayState({ ...thread, status })
    assert.equal(state.busy, false)
    assert.equal(state.message, message)
  }
})
test('activity labels use observed tools without exposing raw shell commands', () => {
  const state = taskOverlayState({ ...thread, status: 'running', activity: [{ text: 'windows_click' }] })
  assert.equal(state.detail, 'Interacting with an app')
  assert.equal(taskOverlayState({ ...thread, status: 'running', activity: [{ text: 'private arbitrary shell command' }] }).detail, 'Working on your request')
})
test('final response is shown only after work ends', () => {
  const messages = [{ role: 'assistant', text: 'Done.' }]
  assert.equal(taskOverlayState({ ...thread, messages, status: 'running' }).reply, undefined)
  assert.equal(taskOverlayState({ ...thread, messages, status: 'done' }).reply, 'Done.')
})
test('an interrupted request never inherits the previous reply',()=>{
  const messages=[{role:'user',text:'First'},{role:'assistant',text:'Completed'},{role:'user',text:'Second'}]
  assert.equal(taskOverlayState({...thread,status:'interrupted',messages}).reply,undefined)
})
