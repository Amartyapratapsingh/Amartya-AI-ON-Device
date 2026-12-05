import { WakeWord } from '../src/wake-word.mjs'
const wake = new WakeWord(process.cwd())
const timeout = setTimeout(async () => { console.log(JSON.stringify({status:'timeout'}));await wake.stop();process.exitCode=1 },20000)
wake.on('status', async status => {
 if (status === 'listening' || status === 'error') { clearTimeout(timeout);console.log(JSON.stringify({status}));await wake.stop();if(status==='error')process.exitCode=1 }
})
wake.start()
