// No request's context reaches another's callbacks, as server and as client: a request is told where the server
// listened or in the flow its own handler started, a pipelined one whatever the one before entered, and an exchange
// over a pooled socket where the request was made. The program is bundled through the plugin and run by a fresh Node
// over an `orivon.net` of real sockets, since the streams' own `nextTick` is the page's there. It awaits nothing inside
// a context, so it measures what the shim's handles keep. `net/tests/context.test.ts` holds the sockets under it.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const PROGRAM = String.raw`
const nodeNet = process.getBuiltinModule('node:net')
const tcp = (raw) => {
  raw.on('error', () => {})
  const readable = new ReadableStream({ start (c) {
    let open = true
    const end = () => { if (open) { open = false; c.close() } }
    raw.on('data', (d) => { c.enqueue(new Uint8Array(d)); if (c.desiredSize <= 0) raw.pause() })
    raw.on('end', end)
    raw.on('close', end)
  }, pull () { raw.resume() } }, { highWaterMark: 1 })
  const writable = new WritableStream({
    write: (d) => new Promise((resolve, reject) => raw.write(d, (error) => error ? reject(error) : resolve())),
    close: () => new Promise((resolve) => raw.end(resolve)),
    abort () { raw.destroy() }
  })
  return { id: 'tcp', closed: new Promise(() => {}), close: async () => { raw.destroySoon() }, readable, writable, remoteAddress: '127.0.0.1', remotePort: raw.remotePort, localAddress: '127.0.0.1', localPort: raw.localPort, setNoDelay: async () => {}, setKeepAlive: async () => {} }
}
globalThis.orivon = { net: {
  connect: ({ port }) => new Promise((resolve) => { const raw = nodeNet.connect(port, '127.0.0.1', () => resolve(tcp(raw))) }),
  listen: ({ port }) => new Promise((resolve) => {
    const real = nodeNet.createServer()
    const connections = new ReadableStream({ start (c) { real.on('connection', (raw) => c.enqueue(tcp(raw))) } })
    real.listen(port, '127.0.0.1', () => resolve({ id: 's', closed: new Promise(() => {}), close: async () => { real.close() }, connections, localAddress: '127.0.0.1', localPort: real.address().port }))
  })
} }
`

const APP = String.raw`
import { AsyncLocalStorage } from 'async_hooks'
import http from 'http'
import net from 'net'

const als = new AsyncLocalStorage()
const wrong = new Set()
let checked = 0
/** A store that is neither the request's own nor one of those Node shows there. */
const check = (what, id, ...also) => {
  const store = als.getStore() ?? 'none'
  checked++
  if (store !== id && !also.includes(store)) wrong.add(what + ' saw ' + (/^[a-z]\d+$/.test(store) ? 'another request' : store))
}
const out = {}

const server = http.createServer((req, res) => {
  const id = req.headers['x-id']
  check('request', 'listen')
  if (req.url === '/enter') als.enterWith(id)
  als.run(id, () => {
    req.on('data', () => { check('req data', id, 'listen'); req.pause(); setTimeout(() => req.resume(), 1) })
    req.on('end', () => {
      check('req end', id, 'listen')
      setTimeout(() => als.run(id, () => {
        res.on('finish', () => check('res finish', id))
        res.write('x'.repeat(20000), () => check('write cb', id))
        res.end('done', () => check('end cb', id))
      }), Math.random() * 3)
    })
  })
})
server.on('upgrade', (req, socket) => { check('upgrade', 'listen'); socket.end('HTTP/1.1 101 x\r\nConnection: Upgrade\r\nUpgrade: z\r\n\r\n') })

const exchange = (port, id, options, done) => als.run(id, () => {
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'x-id': id }, ...options }, (res) => {
    check('response', id)
    setTimeout(() => {
      res.on('data', () => { check('res data', id); res.pause(); setTimeout(() => res.resume(), 1) })
      res.on('end', () => { check('res end', id); done() })
    }, Math.random() * 3)
  })
  req.on('socket', () => check('socket', id))
  req.on('finish', () => check('finish', id))
  req.on('close', () => check('req close', id))
  req.write('a'.repeat(30000), () => check('client write cb', id))
  setTimeout(() => req.end('b', () => check('client end cb', id)), 1)
})

const concurrent = (port) => new Promise((resolve) => {
  let left = 200
  for (let i = 0; i < 200; i++) exchange(port, 'c' + i, {}, () => { if (--left === 0) resolve() })
})

// Several requests in one write: the second is parsed when the first is answered, from the first's handler.
const pipelined = (port) => new Promise((resolve) => {
  const head = (id, more) => 'POST /enter HTTP/1.1\r\nHost: a\r\nx-id: ' + id + '\r\nContent-Length: 3\r\n' + more + '\r\nabc'
  const socket = net.connect(port, '127.0.0.1', () => socket.write(head('p1', '') + head('p2', '') + head('p3', 'Connection: close\r\n')))
  socket.resume()
  socket.on('close', resolve)
})

// As an agent's pool hands a free socket over: connected for one request, given to the next from the first's callback.
const pooled = (port) => new Promise((resolve) => {
  const socket = als.run('f1', () => net.connect(port, '127.0.0.1'))
  socket.once('connect', () => {
    exchange(port, 'f2', { createConnection: (options, hand) => { als.run('f1', () => setTimeout(() => hand(null, socket), 1)) } }, resolve)
  })
})

const upgraded = (port) => new Promise((resolve) => als.run('u1', () => {
  const req = http.request({ host: '127.0.0.1', port, headers: { connection: 'upgrade', upgrade: 'z' } })
  req.on('upgrade', (res, socket) => { check('client upgrade', 'u1'); socket.on('end', () => { check('upgraded end', 'u1'); socket.end(); resolve() }); socket.resume() })
  req.end()
}))

als.run('listen', () => server.listen(0, '127.0.0.1', () => {
  const { port } = server.address()
  concurrent(port).then(() => pipelined(port)).then(() => pooled(port)).then(() => upgraded(port)).then(() => {
    out.checked = checked
    out.wrong = [...wrong].sort()
    console.log(JSON.stringify(out))
    process.exit(0)
  })
}))
`

let dir = ''
let out: { checked: number, wrong: string[] }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-http-context-'))
  // The fake first, in a module of its own, so it is set before the app's modules run.
  writeFileSync(join(dir, 'orivon.mjs'), PROGRAM)
  writeFileSync(join(dir, 'app.mjs'), `import './orivon.mjs'\n${APP}`)
  const built = await esbuild.build({
    entryPoints: [join(dir, 'app.mjs')], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    banner: { js: 'globalThis.self = globalThis;' }
  })
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, timeout: 90_000 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as typeof out
}, 180_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('http in a page bundle', () => {
  it('tells no callback of 200 concurrent, pipelined, pooled and upgraded exchanges another request\'s context', () => {
    expect(out.wrong).toEqual([])
    expect(out.checked).toBeGreaterThan(2000)
  })
})
