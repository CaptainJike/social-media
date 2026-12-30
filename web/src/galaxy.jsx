import React, { useRef, useEffect } from 'react'

// Decorative dust is painted once per size. Interactive records remain native controls.
export function Galaxy({ cloud = false }) {
  const ref = useRef(null)
  useEffect(() => {
    const canvas = ref.current
    function paint() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight
      if (!w || !h) return
      const d = Math.min(2, devicePixelRatio)
      canvas.width = w * d
      canvas.height = h * d
      const c = canvas.getContext('2d')
      c.scale(d, d)
      let seed = 173
      const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
      function glow(x, y, r, color) {
        const g = c.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, color)
        g.addColorStop(1, color.slice(0, 7) + '00')
        c.fillStyle = g
        c.fillRect(x - r, y - r, 2 * r, 2 * r)
      }
      glow(w * 0.05, 0, w * 0.66, '#7b4bf549')
      glow(w * 0.95, h * 0.7, w * 0.54, '#2282f746')
      c.save()
      c.translate(w / 2, h / 2)
      c.rotate(-0.35)
      c.scale(1, cloud ? 0.94 : 0.53)
      const r = Math.min(w * 0.47, h * (cloud ? 0.46 : 0.83))
      glow(0, 0, r, '#7759ff81')
      glow(0, 0, r * 0.66, '#a37aff89')
      glow(0, 0, r * 0.29, '#ffbefa9a')
      for (let i = 0; i < Math.min(w * 26, 17000); i++) {
        const u = rand(),
          z = rand() + rand() + rand() - 1.5
        const angle = cloud
          ? rand() * Math.PI * 2
          : 3.85 * u + Math.PI * (i % 2) + z * (0.23 + u * 0.32)
        const radius = r * (cloud ? Math.sqrt(1 - u * u) : u + 0.07 * z)
        const size = 0.4 + rand() ** 4 * 1.6
        c.globalAlpha = (0.08 + rand() * 0.85) * (1 - u * 0.62)
        c.fillStyle = ['#a190ff', '#90daff', '#fac6ff', '#fff5ed'][i % 4]
        c.fillRect(
          radius * Math.cos(angle),
          radius * Math.sin(angle) + r * (rand() - 0.5) * 0.1,
          size,
          size * 1.5,
        )
      }
      c.restore()
      for (let i = 0; i < (w * h) / 290; i++) {
        const x = rand() * w,
          y = rand() * h,
          size = 0.5 + rand() ** 5 * 1.65
        c.fillStyle = '#e8f2ff'
        c.globalAlpha = 0.18 + rand() * 0.76
        c.fillRect(x, y, size, size)
        if (i % 38 === 0) {
          c.fillRect(x - 3, y, 7, 0.7)
          c.fillRect(x, y - 3, 0.7, 7)
        }
      }
    }
    // Keep the first interactive frame free of decorative drawing.
    let pending
    const watcher = new ResizeObserver(() => {
      if (!pending)
        pending = requestAnimationFrame(() => {
          pending = 0
          paint()
        })
    })
    watcher.observe(canvas)
    return () => {
      watcher.disconnect()
      cancelAnimationFrame(pending)
    }
  }, [cloud])
  return <canvas className="galaxy" ref={ref} aria-hidden="true" />
}
