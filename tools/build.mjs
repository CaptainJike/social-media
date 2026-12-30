import { build, transformSync } from 'esbuild'
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { basename } from 'node:path'
import { gzipSync, brotliCompressSync, constants } from 'node:zlib'

const options = { target: 'es2022', supported: { nesting: false }, minify: true }
const { outputFiles, metafile } = await build({
  entryPoints: ['web/src/main.jsx'],
  entryNames: '[name]-[hash]',
  outdir: 'dist/assets',
  chunkNames: '[name]-[hash]',
  bundle: true,
  jsx: 'automatic',
  splitting: true,
  format: 'esm',
  ...options,
  charset: 'utf8',
  write: false,
  metafile: true,
  loader: { '.html': 'text' },
  plugins: [{
    name: 'styles',
    setup(api) {
      // The shadow editor owns its CSS. Other optional pages install theirs on first import.
      api.onLoad({ filter: /\.css$/ }, ({ path, suffix }) => {
        if (!suffix) return
        const { code } = transformSync(readFileSync(path), { loader: 'css', ...options })
        if (suffix === '?inline') return { contents: code, loader: 'text' }
        if (suffix !== '?lazy') throw Error('未知样式入口 ' + suffix)
        const install = 'document.head.appendChild(document.createElement("style")).textContent='
        return { contents: install + JSON.stringify(code) }
      })
    },
  }],
})

const { outputs } = metafile
const entry = Object.keys(outputs).find((name) => outputs[name].entryPoint === 'web/src/main.jsx')
const preload = new Set()
function preloadImports(key) {
  for (const { path, kind } of outputs[key].imports) {
    if (kind !== 'import-statement' || preload.has(path)) continue
    preload.add(path)
    preloadImports(path)
  }
}
preloadImports(entry)
const url = (path) => '/assets/' + basename(path)
const links = [...preload].map((key) => '<link rel="modulepreload" href="' + url(key) + '">')
links.push('<link rel="stylesheet" href="' + url(outputs[entry].cssBundle) + '">')
const html = readFileSync('index.html', 'utf8')
  .replace('/web/src/main.jsx', url(entry))
  .replace('</head>', '  ' + links.join('\n    ') + '\n  </head>')

mkdirSync('dist/assets', { recursive: true })
for (const { path, contents } of outputFiles) {
  writeFileSync(path, contents)
  if (contents.length <= 256) continue
  writeFileSync(path + '.gz', gzipSync(contents, { level: 9 }))
  writeFileSync(path + '.br', brotliCompressSync(contents, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 10 },
  }))
}
copyFileSync('public/brand.svg', 'dist/brand.svg')
const manifest = 'dist/.assets'
const old = existsSync(manifest) ? readFileSync(manifest, 'utf8').split('\n') : []
const files = new Set(outputFiles.map((f) => basename(f.path)))
writeFileSync(manifest, [...files].join('\n'))
writeFileSync('dist/index.html.tmp', html)
renameSync('dist/index.html.tmp', 'dist/index.html')

// Retire only hashed output recorded by the preceding build.
for (const name of old) {
  if (files.has(name) || !/^[\w-]+-[\w-]{8}\.(js|css)$/.test(name)) continue
  for (const ext of ['', '.br', '.gz']) rmSync('dist/assets/' + name + ext, { force: true })
}
