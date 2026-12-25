#!/usr/bin/env node
// Measures a site's own WebAssembly program, run with `spawn`'s `inPage` and started early by the boot, from the address to
// its first answers:
//   node scripts/program-start.mjs <site> <program.wasm> [args...] [--file <path>]... [--env K=V]... [--argv0 <name>]
//     [--cwd /orivon/app] [--lines 2] [--delay 1] [--runs 20] [--node] [--dist <folder>]... [--same-profile]
//     [--no-early] [--trace <file>] [--calls]
// <site> is a folder that holds the program. Each `--file` is a path in it that the program is given among the app's files, at
// `/orivon/app/<path>`; an argument names it by that path. The program says --lines lines at descriptor 3, and a run ends at
// the last.
//
// It is a page: a whole built Electron app over http://localhost with the two isolation headers, in headless Chrome (CHROME
// names it), with dist/ as `npm run build:dist` wrote it and files whose calls take --delay milliseconds
// (program-start/page.js). The boot config names the start in `early`, unless --no-early. The first run makes the files the
// app opens again in every other, and is not counted. Every run is a new browser, and --same-profile keeps what it stored
// for the next. --node starts the program alone, over the sources, in Node's Workers: the kernel in one and each thread in
// another, as in a tab, over a real folder.
//
// Two or more --dist are compared: their runs take turns, so that what else the machine does falls on each alike.
//
// The stages are the marks of the host (src/shim/wasix/stamp.ts) and of the app, in milliseconds from the navigation, or in
// Node from the start: the middle, the fastest and the slowest, and how far the middle half spreads.

import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import esbuild from 'esbuild'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PREFIX = 'orivon program: '
const RUN_MS = 10_000
const SETTLE_MS = 3000

const { values: options, positionals: [folder, programName, ...args] } = parseArgs({
  allowPositionals: true,
  options: {
    node: { type: 'boolean', default: false },
    runs: { type: 'string', default: '20' },
    file: { type: 'string', multiple: true, default: [] },
    env: { type: 'string', multiple: true, default: [] },
    argv0: { type: 'string' },
    cwd: { type: 'string', default: '/orivon/app' },
    'no-early': { type: 'boolean', default: false },
    lines: { type: 'string', default: '2' },
    delay: { type: 'string', default: '1' },
    dist: { type: 'string', multiple: true, default: [join(ROOT, 'dist')] },
    'same-profile': { type: 'boolean', default: false },
    trace: { type: 'string' },
    calls: { type: 'boolean', default: false }
  }
})
if (folder === undefined || programName === undefined) {
  process.stderr.write('usage: program-start.mjs <site> <program.wasm> [args...] [--file <path>]... [--env K=V]... [--argv0 <name>] [--cwd <folder>] [--lines 2] [--delay 1] [--runs 20] [--node] [--dist <folder>]... [--same-profile] [--no-early] [--trace <file>] [--calls]\n')
  process.exit(64)
}
const site = resolve(folder)
const work = mkdtempSync(join(tmpdir(), 'orivon-program-start-'))
process.on('exit', () => { rmSync(work, { recursive: true, force: true, maxRetries: 3 }) })

const hashOf = (path) => createHash('sha256').update(readFileSync(join(site, path))).digest('hex')
const inSite = (path) => path.replace(/^\/+/, '')

let said
/** The start, said once: what `early` names is what the app's `spawn` says. Hashed before a page asks, whose time it would be. */
function startOf () {
  return said ??= readStart()
}

function readStart () {
  const program = inSite(programName)
  return {
    command: `/${program}`,
    argv0: options.argv0 ?? program.slice(program.lastIndexOf('/') + 1),
    args,
    env: { HOME: '/orivon/app', TMPDIR: '/orivon/app/tmp', PWD: options.cwd, ...Object.fromEntries(options.env.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])) },
    cwd: options.cwd,
    pipes: [3],
    sha256: hashOf(program),
    files: options.file.map(inSite).map((path) => ({ path: `/orivon/app/${path}`, url: `/${path}`, sha256: hashOf(path) }))
  }
}

// ---- The page

/** As a build of the site with `dist` writes it: a newer one places the threads' runtime as a file of its own. */
const configOf = (dist) => ({
  schema: 1,
  ...(existsSync(join(dist, 'electron/thread-runtime.js')) ? { runtime: 'orivon-electron/runtime-apart.js', threadRuntime: 'orivon-electron/thread-runtime.js' } : { runtime: 'orivon-electron/runtime.js' }),
  main: { url: 'main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  ...(options['no-early'] ? {} : { early: { kernel: 'orivon-electron/program-kernel.js', ...startOf() } }),
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '', identify: true },
  appPath: '/orivon/app',
  mainDirname: '/orivon/app'
})

async function pageMain () {
  const { orivonShimPlugin } = await import('../src/shim/bundler/index.js')
  const built = await esbuild.build({
    entryPoints: [join(ROOT, 'scripts/program-start/main.js')],
    bundle: true,
    platform: 'node',
    format: 'iife',
    write: false,
    logLevel: 'error',
    absWorkingDir: ROOT,
    define: { START: JSON.stringify(startOf()), LINES: options.lines },
    plugins: [orivonShimPlugin({ modules: 'shared', role: 'main' })]
  })
  return built.outputFiles[0].contents
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' }

/** The site, and what its files are given from: `stored` is what an earlier run left. */
async function serve () {
  const main = await pageMain()
  const held = { stored: '{}', dist: '' }
  const kept = new Map()
  const fileOf = (path) => {
    if (path.startsWith('/orivon-electron/')) return join(held.dist, 'electron', path.slice('/orivon-electron/'.length))
    return join(site, path)
  }
  const bodyOf = (path) => {
    if (path === '/') return `<!doctype html><title>program-start</title><script src="page.js"></script><script src="orivon-electron/boot.js"></script><script>__orivonElectronBoot(${JSON.stringify(configOf(held.dist))})</script>`
    if (path === '/page.js') return `const STORED = ${held.stored}, DELAY = ${options.delay};\n${readFileSync(join(ROOT, 'scripts/program-start/page.js'), 'utf8')}`
    if (path === '/main.js') return main
    const file = fileOf(path)
    if (file === undefined || !existsSync(file) || !statSync(file).isFile()) return undefined
    if (!kept.has(file)) kept.set(file, readFileSync(file))
    return kept.get(file)
  }
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    const body = path.includes('..') ? undefined : bodyOf(path)
    response.writeHead(body === undefined ? 404 : 200, {
      'Content-Type': TYPES[path === '/' ? '.html' : extname(path)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      // A browser that is kept is what a second visit is measured in.
      'Cache-Control': options['same-profile'] && !['/', '/page.js'].includes(path) ? 'max-age=3600' : 'no-store'
    })
    response.end(body)
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { held, server, address: `http://localhost:${server.address().port}/` }
}

/** Chrome's own protocol, over the socket it names as it starts. */
async function openBrowser (profile) {
  const chrome = process.env.CHROME
  if (!chrome) throw new Error('CHROME names a Chrome, such as the one `npx @puppeteer/browsers install chrome-headless-shell@stable` fetches')
  const child = spawn(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const url = await new Promise((resolve, reject) => {
    let text = ''
    child.stderr.on('data', (data) => {
      text += data
      const found = /DevTools listening on (\S+)/.exec(text)
      if (found !== null) resolve(found[1])
    })
    child.on('exit', () => { reject(new Error(`Chrome did not start: ${text}`)) })
  })
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const waiting = new Map()
  const listeners = new Set()
  let last = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id === undefined) { for (const listener of listeners) listener(message); return }
    if (!waiting.has(message.id)) return
    const { resolve, reject } = waiting.get(message.id)
    waiting.delete(message.id)
    if (message.error === undefined) resolve(message.result); else reject(new Error(message.error.message))
  }
  return {
    send: async (method, params = {}, sessionId) => await new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject })
      socket.send(JSON.stringify({ id: last, method, params, ...(sessionId === undefined ? {} : { sessionId }) }))
    }),
    on: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    close: async (kept) => {
      const gone = new Promise((resolve) => { child.on('exit', resolve) })
      // One that is asked to close writes what it keeps for the next.
      if (kept) socket.send(JSON.stringify({ id: ++last, method: 'Browser.close' }))
      else {
        socket.close()
        child.kill('SIGKILL')
      }
      await gone
    }
  }
}

/** One start in a browser of its own: the time of each stage, from the navigation. */
async function runPage ({ address, held }, profile, keep) {
  const browser = await openBrowser(profile)
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const events = []
    let traced
    const complete = new Promise((resolve) => { traced = resolve })
    const said = []
    browser.on(({ method, params }) => {
      if (method === 'Tracing.dataCollected') events.push(...params.value)
      else if (method === 'Tracing.tracingComplete') traced()
      else if (method === 'Runtime.exceptionThrown') said.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
      else if (method === 'Runtime.consoleAPICalled') said.push(params.args.map((arg) => arg.value ?? arg.description).join(' '))
    })
    await browser.send('Runtime.enable', {}, sessionId)
    await browser.send('Page.enable', {}, sessionId)
    const more = options.trace === undefined ? [] : ['devtools.timeline', 'v8', 'disabled-by-default-v8.compile', 'v8.wasm', 'disabled-by-default-v8.wasm.detailed', 'loading']
    await browser.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['blink.user_timing', ...more], excludedCategories: ['*'] } })
    await browser.send('Page.navigate', { url: address }, sessionId)
    const value = async (expression) => {
      const { result, exceptionDetails } = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (exceptionDetails !== undefined) throw new Error(`${exceptionDetails.exception?.description ?? exceptionDetails.text}\n${said.join('\n')}`)
      return result.value
    }
    const answer = value(`(async () => {
      while (globalThis.programStart?.done === undefined) await new Promise((resolve) => setTimeout(resolve, 50))
      const text = await programStart.done
      const at = (name) => performance.getEntriesByName(new URL(name, location.href).href)[0]?.responseEnd
      return { text, asked: programStart.asked, runtime: at('orivon-electron/runtime-apart.js') ?? at('orivon-electron/runtime.js') }
    })()`)
    let timer
    const late = new Promise((resolve, reject) => { timer = setTimeout(() => { reject(new Error(`no answer in ${RUN_MS / 1000} s from ${held.dist}\n${said.join('\n')}`)) }, RUN_MS) })
    const { text, asked, runtime } = await Promise.race([answer, late]).finally(() => { clearTimeout(timer) })
      .catch(async (error) => { console.error(await value('({ said: programStart.said.join(""), asked: programStart.asked, last: programStart.last })')); throw error })
    if (keep) held.stored = JSON.stringify(await value('programStart.files()'))
    await browser.send('Tracing.end')
    await complete
    if (options.trace !== undefined) writeFileSync(options.trace, JSON.stringify(events))
    const start = events.find((event) => event.name === 'navigationStart' && event.args.data?.documentLoaderURL === address)
    const stages = events.filter((event) => event.name.startsWith(PREFIX)).map((event) => [event.name.slice(PREFIX.length), (event.ts - start.ts) / 1000])
    return { stages: new Map([['the runtime script is here', runtime], ...stages].sort((a, b) => a[1] - b[1])), asked, text }
  } finally {
    // Chrome keeps the code it made of a program some seconds after the program has run.
    if (options['same-profile']) await new Promise((resolve) => { setTimeout(resolve, SETTLE_MS) })
    await browser.close(options['same-profile'])
  }
}

/** The runs of each build. */
async function pages (count) {
  const served = await serve()
  const runs = options.dist.map(() => [])
  for (let round = 0; round <= count; round++) {
    for (const [at, dist] of options.dist.entries()) {
      if (round === 0 && at > 0 && !options['same-profile']) continue
      served.held.dist = resolve(dist)
      const profile = join(work, options['same-profile'] ? `profile-${at}` : `profile-${at}-${round}`)
      const run = await runPage(served, profile, round === 0 && at === 0)
      if (!options['same-profile']) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      if (round > 0) runs[at].push(run)
    }
  }
  served.server.close()
  return runs
}

// ---- Node

/** Loaded into every Worker first: each says its marks as it makes them. */
const TELL = `const marks = new BroadcastChannel('orivon-marks')
marks.unref()
globalThis.performance.mark = (name) => { marks.postMessage([name, performance.timeOrigin + performance.now()]) }
`

async function inNode (count) {
  const outfile = join(work, 'harness.mjs')
  const { buildGuest } = await import('../src/shim/wasix/tests/support/guest-bundle.mjs')
  // The kernel's Worker is Node's in this process (program-start/node-kernel.ts).
  const kernel = {
    name: 'node-kernel',
    setup (build) { build.onResolve({ filter: /[\\/]launch\.js$/ }, () => ({ path: join(ROOT, 'scripts/program-start/node-kernel.ts') })) }
  }
  await esbuild.build({ entryPoints: [join(ROOT, 'scripts/program-start/node.ts')], bundle: true, platform: 'node', format: 'esm', target: 'es2022', outfile, logLevel: 'error', absWorkingDir: ROOT, plugins: [kernel], banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } })
  const start = { site, start: startOf(), lines: Number(options.lines), guest: await buildGuest(esbuild), root: join(work, 'root') }
  writeFileSync(join(work, 'start.json'), JSON.stringify(start))
  writeFileSync(join(work, 'tell.mjs'), TELL)
  const runs = []
  for (let at = 0; at <= count; at++) {
    // A process of its own, as a page is: an engine keeps what it compiled.
    const child = spawn(process.execPath, ['--experimental-wasm-exnref', '--import', join(work, 'tell.mjs'), outfile, join(work, 'start.json')], { stdio: ['ignore', 'pipe', 'inherit'], timeout: RUN_MS })
    let text = ''
    child.stdout.on('data', (data) => { text += data })
    const code = await new Promise((resolve) => { child.on('close', resolve) })
    if (code !== 0) throw new Error(`a run ended with ${String(code)}`)
    const { stages, said } = JSON.parse(text)
    if (at > 0) runs.push({ stages: new Map(stages), text: said })
  }
  return runs
}

// ---- The table

const count = Number(options.runs)
const builds = options.node ? [await inNode(count)] : await pages(count)

/** Threads are numbered on from the program's own number, which is another in each run. */
function counted (stages) {
  const ids = [...stages.keys()].map((name) => Number(/^thread (\d+) /.exec(name)?.[1] ?? Infinity))
  const first = Math.min(...ids)
  return new Map([...stages].map(([name, at]) => [name.replace(/^thread (\d+) /, (_, id) => `thread ${String(Number(id) - first + 1)} `), at]))
}
const measured = builds.map((runs) => runs.map(({ stages }) => counted(stages)))
const summary = (times) => {
  if (times.length === 0) return undefined
  times.sort((a, b) => a - b)
  const at = (part) => times[Math.round(part * (times.length - 1))]
  return { middle: at(0.5), least: times[0], most: times.at(-1), spread: at(0.75) - at(0.25) }
}
const names = [...new Set(measured.flat().flatMap((stages) => [...stages.keys()]))]
const rows = names.map((name) => ({ name, of: measured.map((runs) => summary(runs.map((stages) => stages.get(name)).filter((time) => time !== undefined))) }))
  .sort((a, b) => (a.of[0] ?? a.of.at(-1)).middle - (b.of[0] ?? b.of.at(-1)).middle)
const cells = (values) => values.map((value) => (typeof value === 'number' ? value.toFixed(0) : value ?? '-').padStart(7)).join('')
console.log(`${String(count)} starts in ${options.node ? 'Node' : 'a page'}, ms`)
if (builds.length > 1) for (const [at, dist] of options.dist.entries()) console.log(`  ${String(at + 1)}: ${dist}`)
console.log(builds.map(() => cells(['middle', 'least', 'most', 'spread'])).join('   '))
for (const { name, of } of rows) console.log(`${of.map((one) => cells([one?.middle, one?.least, one?.most, one?.spread])).join('   ')}  ${name}`)
if (options.calls) console.log(builds[0].at(-1).asked, builds[0].at(-1).text)
process.exit(0)
