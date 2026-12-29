import { build } from 'vite'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

await build({ build: { target: 'es2022', modulePreload: { polyfill: false } } })
const dir = 'dist/assets/'
const assets = readdirSync(dir)
for (const file of assets) {
  if (!/\.(js|css)$/.test(file)) continue
  const bytes = readFileSync(dir + file)
  if (bytes.length > 1024) writeFileSync(dir + file + '.gz', gzipSync(bytes, { level: 9 }))
}
writeFileSync('dist/.assets', assets.join('\n'))
