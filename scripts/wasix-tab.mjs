#!/usr/bin/env node
// Runs a WASIX program in a tab of full Chromium, as a page that is cross-origin isolated runs it:
//   node scripts/wasix-tab.mjs <folder> <program.wasm> [args]
// The folder's files are the program's `/`, in memory. PLAYWRIGHT names the playwright package to drive the browser with,
// where it is not one of this package's own; CHROMIUM a browser to use in place of playwright's. SERVE=echo or
// SERVE=script serves the program a socket at /run/user/1000/wayland-0 (wasix-tab/server.ts); ENV="K=V K=V" is its environment.
// KERNEL=worker puts the kernel in a Worker of its own.

import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { buildGuest } from '../src/shim/wasix/tests/support/guest-bundle.mjs'

const [folder, program, ...args] = process.argv.slice(2)
if (program === undefined) { process.stderr.write('usage: wasix-tab.mjs <folder> <program.wasm> [args]\n'); process.exit(64) }
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const bundle = (entry, define) => esbuild.build({
  entryPoints: [join(root, entry)], bundle: true, platform: 'browser', format: 'iife', target: 'es2022', write: false,
  absWorkingDir: root, logLevel: 'error', alias: { 'path/posix': join(root, 'src/shim/polyfills/path.ts') }, define: { ...define, 'process.env.NODE_ENV': '"production"' }
})
const pageServer = await bundle('scripts/wasix-tab/server.ts', {})
const built = await bundle('scripts/wasix-tab/page.ts', { GUEST: JSON.stringify(await buildGuest(esbuild)), SERVER: JSON.stringify(pageServer.outputFiles[0].text) })
/** What the page may ask for, by its path: nothing else of this computer is served. */
const served = new Map(readdirSync(join(root, 'src/shim/wasix/programs')).map((name) => [`programs/${name}`, join(root, 'src/shim/wasix/programs', name)]))
const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(folder.length).replace(/^\//, ''))
for (const file of files) served.set(`files/${file}`, join(folder, file))
/** WebAssembly may be compiled and script text may not: a site's own policy has no less. The Workers here are blobs. */
const POLICY = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:"
const server = createServer((request, response) => {
  const path = decodeURIComponent((request.url ?? '/').slice(1))
  const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Content-Security-Policy': POLICY }
  if (path === '') { response.writeHead(200, { ...headers, 'Content-Type': 'text/html' }); response.end('<script src="/page.js"></script>') }
  else if (path === 'page.js') { response.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' }); response.end(built.outputFiles[0].text) }
  else if (served.has(path)) { response.writeHead(200, headers); response.end(readFileSync(served.get(path))) }
  else { response.writeHead(404, headers); response.end() }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ channel: 'chromium', ...(process.env.CHROMIUM === undefined ? {} : { executablePath: process.env.CHROMIUM }) })
let code = 1
try {
  const page = await browser.newPage()
  page.on('pageerror', (error) => process.stderr.write(`page: ${error}\n`))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const serve = process.env.SERVE === undefined ? {} : { serve: { path: '/run/user/1000/wayland-0', kind: process.env.SERVE } }
  const env = (process.env.ENV ?? '').split(' ').filter((entry) => entry !== '')
  const { output, status, seen } = await page.evaluate((what) => globalThis.run(what), { program, args, env, files, ...serve, worker: process.env.KERNEL === 'worker' })
  process.stdout.write(output)
  if (seen !== undefined && seen.length > 0) process.stdout.write(`server saw: ${seen.join(' | ')}\n`)
  process.stderr.write(`${browser.version()}: ended with ${JSON.stringify(status)}\n`)
  code = status.code ?? 1
} finally {
  await browser.close()
  server.close()
}
process.exit(code)
