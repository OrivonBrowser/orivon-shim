#!/usr/bin/env node
// Random programs that look at names while they change others, in Chromium and on this computer's Linux, compared line by line:
//   node scripts/wasix-names.mjs <the fixture names-model.c built by Linux's own compiler> <first seed> <last seed>
// Each seed runs as one program with a child, and as two that know of each other by files alone. JOBS pages run side by side.
// CHROMIUM is the browser's program.

import { execFile, spawn } from 'node:child_process'
import { chownSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'
import esbuild from 'esbuild'
import { buildGuest } from '../src/shim/wasix/tests/support/guest-bundle.mjs'

const [native, first, last] = process.argv.slice(2)
if (last === undefined || process.env.CHROMIUM === undefined) { process.stderr.write('usage: CHROMIUM=<browser> wasix-names.mjs <native program> <first seed> <last seed>\n'); process.exit(64) }
const TURNS = '60'
const FILES = ['m/a/index.js', 'm/a/package.json', 'm/a/lib/x.js', 'm/a/lib/y.js', 'm/b/b.js', 'm/b/Case.js']
const root = fileURLToPath(new URL('../', import.meta.url))
const built = await esbuild.build({
  entryPoints: [join(root, 'scripts/wasix-tab/names.ts')], bundle: true, platform: 'browser', format: 'iife', target: 'es2022', write: false, absWorkingDir: root, logLevel: 'error',
  alias: { 'path/posix': join(root, 'src/shim/polyfills/path.ts') }, define: { GUEST: JSON.stringify(await buildGuest(esbuild)), 'process.env.NODE_ENV': '"production"' }
})
const program = inflateRawSync(Buffer.from(JSON.parse(readFileSync(join(root, 'src/shim/wasix/tests/fixtures/names-model.generated.json'), 'utf8')).exceptions, 'base64'))
const served = { '/': ['text/html', '<script src="/page.js"></script>'], '/page.js': ['text/javascript', built.outputFiles[0].text], '/program': ['application/wasm', program] }
const server = createServer((request, response) => {
  const [type, body] = served[request.url] ?? []
  response.writeHead(body === undefined ? 404 : 200, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', ...(type === undefined ? {} : { 'Content-Type': type }) })
  response.end(body)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

async function onLinux (all) {
  // A folder of its own inside that: a link the program moves up may lead out of the folder it works in.
  const above = mkdtempSync(join(tmpdir(), 'orivon-names-linux-'))
  const folder = join(above, 'w')
  try {
    for (const file of FILES) { mkdirSync(dirname(join(folder, file)), { recursive: true }); writeFileSync(join(folder, file), `content of ${file}\n`); utimesSync(join(folder, file), 315532800, 315532800) }
    // A mode refuses nothing to root.
    const user = process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {}
    if (user.uid !== undefined) for (const each of ['..', '.', 'm', 'm/a', 'm/b', 'm/a/lib', ...FILES]) chownSync(join(folder, each), user.uid, user.gid)
    await Promise.all(all.map((args) => promisify(execFile)(native, args, { cwd: folder, ...user })))
    return readFileSync(join(folder, 'log.0'), 'latin1') + readFileSync(join(folder, 'log.1'), 'latin1')
  } finally { rmSync(above, { recursive: true, force: true }) }
}

/** Chromium over the pipe of its DevTools protocol, and a page in it. */
async function openPage () {
  const profile = mkdtempSync(join(tmpdir(), 'orivon-names-chromium-'))
  const child = spawn(process.env.CHROMIUM, ['--headless=new', '--no-sandbox', '--mute-audio', '--no-first-run', '--disable-component-update', '--disable-background-networking', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const waiting = new Map()
  let next = 0
  let held = ''
  child.stdio[4].setEncoding('utf8').on('data', (text) => {
    const messages = (held + text).split('\0')
    held = messages.pop()
    for (const message of messages.map((each) => JSON.parse(each))) if (message.id !== undefined) { const { resolve, reject } = waiting.get(message.id); if (message.error) reject(new Error(message.error.message)); else resolve(message.result) }
  })
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { waiting.set(++next, { resolve, reject }); child.stdio[3].write(`${JSON.stringify({ id: next, method, params, sessionId })}\0`) })
  const { targetId } = await send('Target.createTarget', { url: `http://127.0.0.1:${server.address().port}/` })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  while (!await evaluate('typeof together === "function"').catch(() => false)) await new Promise((resolve) => { setTimeout(resolve, 50) })
  return { evaluate, close: async () => { await new Promise((resolve) => { child.once('exit', resolve); child.kill() }); rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } }
}

let seed = Number(first)
let [right, wrong, asked, looks] = [0, 0, 0, 0]
await Promise.all(Array.from({ length: Number(process.env.JOBS ?? 1) }, async () => {
  // One page for them all: it finds no memory after some hundred programs where the Workers of those that ended are left running (wasix-tab/names.ts).
  const page = await openPage()
  while (seed <= Number(last)) {
    const mine = seed++
    for (const [what, all] of [['one program', [[String(mine), TURNS]]], ['two programs', [0, 1].map((me) => [String(mine), TURNS, `files:${me}:12`])]]) {
      const linux = await onLinux(all)
      const { log, ran } = await page.evaluate(`together(${JSON.stringify(all)})`).catch((error) => ({ log: '', ran: [{ output: String(error), asked: 0 }] }))
      asked += ran.reduce((sum, each) => sum + each.asked, 0)
      looks += log.match(/ (?:l?stat|same|empty|from) /g)?.length ?? 0
      if (log === linux) { right++; continue }
      wrong++
      const [ours, theirs] = [log.split('\n'), linux.split('\n')]
      const at = theirs.findIndex((line, n) => line !== ours[n])
      console.log(`seed ${mine}, ${what}, differs at line ${at}:\n  Linux: ${theirs.slice(Math.max(0, at - 1), at + 2).join('\n         ')}\n  here:  ${ours.slice(Math.max(0, at - 1), at + 2).join('\n         ')}\n  ${ran.map(({ output }) => output).join('')}`)
    }
  }
  await page.close()
}))
server.close()
console.log(`${right} as on Linux, ${wrong} not; ${asked} of ${looks} looks asked the kernel`)
process.exit(wrong === 0 ? 0 : 1)
