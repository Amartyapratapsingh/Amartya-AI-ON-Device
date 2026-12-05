import { packager } from '@electron/packager'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
if (!existsSync('native/bin/WindowsBridge.exe')) throw new Error('Build the native helper first: npm run build:native')
const paths = await packager({
  dir: resolve('.'), name: 'Amartya AI', out: resolve('dist/v0.12.4'),
  platform: 'win32', arch: process.arch, electronVersion: '45.5.0',
  asar: false, prune: true, overwrite: false,
  appVersion: '0.12.4', executableName: 'Amartya AI',
  ignore: [/^\/presentations(?:\/|$)/, /^\/dist(?:\/|$)/, /^\/\.local(?:\/|$)/, /^\/\.git(?:\/|$)/, /^\/bol(?:\/|$)/, /^\/research(?:\/|$)/, /^\/tests(?:\/|$)/, /^\/native\/obj(?:\/|$)/],
  win32metadata: { CompanyName: 'Personal', FileDescription: 'Amartya AI for Windows', ProductName: 'Amartya AI' },
})
console.log(paths.join('\n'))
