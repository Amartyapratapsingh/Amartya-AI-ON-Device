const { execFile } = require('node:child_process')
const path = require('node:path')
const executable = path.join(__dirname, '..', 'native', 'bin', 'WindowsBridge.exe')

function onCurrentDesktop(win) {
  const handle = win.getNativeWindowHandle().readBigUInt64LE().toString()
  return new Promise(resolve => {
    execFile(executable, ['--current-desktop', handle], { windowsHide: true, timeout: 1500 }, (error, output) => {
      resolve(!error && output.trim() === 'current')
    })
  })
}
module.exports = { onCurrentDesktop }
