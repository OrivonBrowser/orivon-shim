// `createHook` is told the resources of the network side under Node's provider names, with Node's triggers, so a library
// that carries a context by these events alone (cls-hooked) keeps it in a socket's, a lookup's and a request's callbacks.
// The expectations are what the same program prints under Node 24.11.1. It is bundled through the plugin and run by a
// fresh Node over an `orivon.net` of real sockets (`../../http/tests/context.test.ts` says why).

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
const nodeDgram = process.getBuiltinModule('node:dgram')
globalThis.orivon = { net: {
  udpBind: async ({ port }) => {
    const u = nodeDgram.createSocket('udp4')
    await new Promise((resolve) => u.bind(port ?? 0, '127.0.0.1', resolve))
    const readable = new ReadableStream({ start (c) { u.on('message', (d, i) => c.enqueue({ data: new Uint8Array(d), address: i.address, port: i.port, family: 'IPv4' })) } })
    const writable = new WritableStream({ write: (m) => new Promise((resolve, reject) => u.send(m.data, m.port, m.address, (e) => e ? reject(e) : resolve())) })
    return { id: 'u', closed: new Promise(() => {}), close: async () => u.close(), readable, writable, refusals: new ReadableStream(), localAddress: '127.0.0.1', localPort: u.address().port }
  },
  lookup: async () => [{ address: '127.0.0.1', family: 'IPv4' }],
  connect: ({ port }) => new Promise((resolve) => { const raw = nodeNet.connect(port, '127.0.0.1', () => resolve(tcp(raw))) }),
  listen: ({ port }) => new Promise((resolve) => {
    const real = nodeNet.createServer()
    const connections = new ReadableStream({ start (c) { real.on('connection', (raw) => c.enqueue(tcp(raw))) } })
    real.listen(port, '127.0.0.1', () => resolve({ id: 's', closed: new Promise(() => {}), close: async () => { real.close() }, connections, localAddress: '127.0.0.1', localPort: real.address().port }))
  })
} }
`

const APP = String.raw`
import { createHook, executionAsyncId } from 'async_hooks'
import dgram from 'dgram'
import dns from 'dns'
import http from 'http'
import net from 'net'

const WANTED = /^(TCPWRAP|TCPCONNECTWRAP|TCPSERVERWRAP|UDPWRAP|GETADDRINFOREQWRAP|SHUTDOWNWRAP|HTTPINCOMINGMESSAGE|HTTPCLIENTREQUEST)$/
const types = new Map()
const told = {}
const tags = new Map()
let current
const outer = []
createHook({
  init (id, type, trigger) {
    // A store carried by these events alone, as cls-hooked carries its own.
    if (current !== undefined) tags.set(id, current)
    if (!WANTED.test(type)) return
    types.set(id, type)
    told[type + ' from ' + (types.get(trigger) ?? 'code')] = true
  },
  before (id) { outer.push(current); if (tags.has(id)) current = tags.get(id); if (types.has(id)) told[types.get(id) + ' before'] = true },
  after (id) { current = outer.pop() },
  destroy (id) { if (types.has(id)) told[types.get(id) + ' destroyed'] = true }
}).enable()

const lost = new Set()
const check = (what, tag) => { if (current !== tag) lost.add(what + ' saw ' + current) }
const tagged = (tag, fn) => { const was = current; current = tag; try { fn() } finally { current = was } }

const tcp = () => new Promise((resolve) => tagged('tcp', () => {
  const server = net.createServer((c) => {
    check('connection', 'tcp')
    c.on('data', () => c.end('pong'))
  })
  server.listen(0, '127.0.0.1', () => {
    const client = net.connect(server.address().port, 'localhost', () => { check('connect', 'tcp'); client.write('ping') })
    client.on('data', () => check('client data', 'tcp'))
    client.on('end', () => client.end())
    client.on('close', () => { check('client close', 'tcp'); server.close(resolve) })
  })
}))

const udp = () => new Promise((resolve) => tagged('udp', () => {
  const socket = dgram.createSocket('udp4')
  socket.on('message', () => { check('message', 'udp'); socket.close(resolve) })
  socket.bind(0, '127.0.0.1', () => socket.send('x', socket.address().port, '127.0.0.1'))
}))

const names = () => new Promise((resolve) => tagged('dns', () => dns.lookup('a.example', () => { check('lookup', 'dns'); resolve() })))

const web = () => new Promise((resolve) => tagged('http', () => {
  const server = http.createServer((req, res) => { check('request', 'http'); res.end('ok') })
  server.listen(0, '127.0.0.1', () => {
    http.get({ host: '127.0.0.1', port: server.address().port, agent: false }, (res) => {
      check('response', 'http')
      res.resume()
      res.on('end', () => { check('response end', 'http'); server.close(resolve) })
    })
  })
}))

tcp().then(udp).then(names).then(web).then(() => setTimeout(() => {
  console.log(JSON.stringify({ told: Object.keys(told).sort(), lost: [...lost] }))
  process.exit(0)
}, 100))
`

const EXPECTED = [
  'GETADDRINFOREQWRAP before',
  'GETADDRINFOREQWRAP destroyed',
  'GETADDRINFOREQWRAP from TCPWRAP',
  'GETADDRINFOREQWRAP from code',
  'HTTPCLIENTREQUEST before',
  'HTTPCLIENTREQUEST destroyed',
  'HTTPCLIENTREQUEST from code',
  'HTTPINCOMINGMESSAGE before',
  'HTTPINCOMINGMESSAGE destroyed',
  'HTTPINCOMINGMESSAGE from TCPWRAP',
  'SHUTDOWNWRAP before',
  'SHUTDOWNWRAP destroyed',
  'SHUTDOWNWRAP from TCPWRAP',
  'TCPCONNECTWRAP before',
  'TCPCONNECTWRAP destroyed',
  'TCPCONNECTWRAP from TCPWRAP',
  'TCPSERVERWRAP before',
  'TCPSERVERWRAP destroyed',
  'TCPSERVERWRAP from code',
  'TCPWRAP before',
  'TCPWRAP destroyed',
  'TCPWRAP from TCPSERVERWRAP',
  'TCPWRAP from code',
  'UDPWRAP before',
  'UDPWRAP destroyed',
  'UDPWRAP from code'
]

let dir = ''
let out: { told: string[], lost: string[] }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-net-hooks-'))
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

describe('createHook over the network side', () => {
  it('is told each resource under its name and trigger, and its events', () => {
    expect(out.told).toEqual(EXPECTED)
  })

  it('carries a store a library keeps by these events alone, as cls-hooked does', () => {
    expect(out.lost).toEqual([])
  })
})
