import { open, link, unlink, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

function mediaUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/.test(url.hostname))
    throw new Error('Use the direct HTTPS media URL exposed by Instagram.')
  return url
}

export async function saveVideo(value, directory, signal, request = fetch) {
  let url = mediaUrl(value), response
  for (let hop = 0; hop < 5; hop++) {
    response = await request(url, { signal, redirect: 'manual' })
    if (![301, 302, 303, 307, 308].includes(response.status)) break
    await response.body?.cancel()
    url = mediaUrl(new URL(response.headers.get('location'), url))
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Instagram did not return a downloadable video.')
  }
  await mkdir(directory, { recursive: true })
  const stem = 'Reel-' + randomUUID()
  const destination = join(directory, stem + '.mp4'), temp = join(directory, stem + '.part')
  const file = await open(temp, 'wx')
  try {
    let size = 0, header = Buffer.alloc(0)
    for await (const chunk of response.body) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > 512 * 1024 * 1024) throw new Error('Video exceeds 512 MB.')
      if (header.length < 12) {
        header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)])
        if (header.length >= 12 && header.toString('ascii', 4, 8) !== 'ftyp')
          throw new Error('This URL returned a page or unsupported format. Use the browser’s download action if available.')
      }
      await file.writeFile(chunk)
    }
    if (size < 16) throw new Error('Incomplete video.')
    await file.close()
    signal.throwIfAborted()
    await link(temp, destination)
    return destination
  } finally { await file.close(); await unlink(temp) }
}
