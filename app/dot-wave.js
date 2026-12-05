// One continuous animation clock; task updates never restart the wave.
if (new URLSearchParams(location.search).has('aura')) {
  const canvas = document.createElement('canvas')
  canvas.id = 'dot-wave'
  canvas.setAttribute('aria-hidden', 'true')
  document.querySelector('.dot-field').replaceWith(canvas)
  const ctx = canvas.getContext('2d', { alpha: true })
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let width = 0, height = 0, previous = -Infinity, frame = 0
  function resize() {
    width = innerWidth; height = innerHeight
    const scale = Math.min(devicePixelRatio, 1.5)
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
  }
  function draw(time) {
    ctx.clearRect(0, 0, width, height)
    const t = time / 1000
    const paths = Array.from({ length: 12 }, () => new Path2D())
    // Undulating rows and a travelling diagonal crest, with a visible base field.
    for (let y = -16; y < height + 16; y += 12) {
      for (let x = -16; x < width + 16; x += 12) {
        const phase = x * .012 + y * .008 + Math.sin(y * .007 - t * .55) * .9 - t * 1.8
        const wave = Math.sin(phase)
        const crest = Math.pow((wave + 1) / 2, 6)
        const edge = Math.max(Math.abs(x / width * 2 - 1), Math.abs(y / height * 2 - 1))
        const dx = Math.cos(y * .018 - t * 1.2) * 3.5
        const dy = wave * 8 + Math.sin(x * .006 + t) * 3
        const alpha = .09 + edge * .12 + crest * (.27 + (1 - edge) * .16)
        const path = paths[Math.min(11, Math.floor(alpha * 22))]
        const radius = .65 + crest * (.65 + (1 - edge) * .4)
        path.moveTo(x + dx + radius, y + dy)
        path.arc(x + dx, y + dy, radius, 0, Math.PI * 2)
      }
    }
    paths.forEach((path, i) => { ctx.fillStyle = `rgba(104,176,255,${(i + .5) / 22})`; ctx.fill(path) })
    canvas.dataset.frame = String(++frame)
  }
  function tick(time) {
    if (!document.hidden && time - previous >= 1000 / 30 && (!reduced.matches || frame === 0)) {
      draw(reduced.matches ? 0 : time); previous = time
    }
    requestAnimationFrame(tick)
  }
  addEventListener('resize', () => { resize(); frame = 0 })
  reduced.addEventListener('change', () => { frame = 0 })
  resize(); requestAnimationFrame(tick)
}
