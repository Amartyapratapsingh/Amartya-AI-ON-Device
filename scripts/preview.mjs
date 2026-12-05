// Read-only UI preview for browser inspection. No agent APIs, credentials, or desktop tools.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
const files = new Map([['/', ['app/index.html', 'text/html']], ['/style.css', ['app/style.css', 'text/css']], ['/renderer.js', ['app/renderer.js', 'text/javascript']]])
createServer(async (req, res) => {
  const file = files.get(new URL(req.url, 'http://localhost').pathname)
  if (!file || req.method !== 'GET') { res.writeHead(404); res.end(); return }
  try {
    res.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8`, 'X-Content-Type-Options': 'nosniff' })
    res.end(await readFile(resolve(file[0])))
  } catch { res.writeHead(500); res.end('Preview unavailable') }
}).listen(4317, '127.0.0.1', () => console.log('Read-only preview: http://127.0.0.1:4317'))
