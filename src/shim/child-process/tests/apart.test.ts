// Reference: Node on Linux.
//
// What a page and the children it forks share when the browser runs the two apart, as Orivon does: no `BroadcastChannel`
// and no Web Lock reaches from one to the other (./support/apart-process.mjs). Each program prints what Node on Linux prints:
// where the tests run on Linux, Node runs it too.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { op, wasiModule } from '../../wasi/tests/support/wasm-module.js'
import { openApart, type Apart } from './support/apart.js'

let apart: Apart
beforeAll(async () => { apart = await openApart() }, 120_000)
afterAll(async () => { await apart.close() })

/** `ask`: the text a client gets from `to` when it says `say`, until the other end closes or 3 s. */
const COMMON = `const cp = require('child_process'), net = require('net'), fs = require('fs')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const next = (from, event) => new Promise((r) => from.once(event, r))
const open = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, host: '127.0.0.1' })))
const ask = (to, say) => new Promise((r) => {
  const s = net.connect(to); let got = ''
  s.setEncoding('utf8'); s.on('data', (d) => { got += d }); s.on('error', (e) => { got += e.code }); s.on('close', () => r(got)); setTimeout(() => s.destroy(), 3000).unref()
  if (say) s.write(say)
})
`
const program = (parent: string, child: string): string => `${COMMON}
if (process.argv[2] === 'c') { ${child} } else { (async () => { ${parent} })().catch((e) => console.log('threw', e.stack)).then(() => console.log('END')) }
`

const PROGRAMS: Record<string, { readonly prints: readonly string[], readonly text: string }> = {
  'a socket handed over after its first bytes': { prints: ['child has one;child read two;', 'closed', 'exit 0'], text: program(`
    const c = cp.fork(__filename, ['c']); await next(c, 'message')
    const server = net.createServer((s) => s.once('data', (d) => { s.pause(); c.send('first ' + d, s) }))
    const client = net.connect(await open(server)); client.setEncoding('utf8'); client.write('one')
    let got = ''; client.on('data', (d) => { got += d; if (got.endsWith('one;')) client.write('two') ; if (got.endsWith('two;')) client.end() })
    const said = next(c, 'message'); await next(client, 'close'); console.log(got)
    console.log(await said); server.close(); c.disconnect(); console.log('exit', await next(c, 'exit'))`, `
    process.on('message', (m, s) => { s.write('child has ' + m.slice(6) + ';'); s.on('data', (d) => s.write('child read ' + d + ';')); s.on('close', () => process.send('closed')) })
    process.send('ready')`) },

  'a socket handed over, used on after disconnect()': { prints: ['child has it;child read one;child read two;', 'exit 0'], text: program(`
    const c = cp.fork(__filename, ['c']); await next(c, 'message')
    const server = net.createServer((s) => c.send('it', s)), client = net.connect(await open(server)); client.setEncoding('utf8')
    let got = String(await next(client, 'data')); server.close(); c.disconnect(); await next(c, 'disconnect'); const exit = next(c, 'exit')
    for (const each of ['one', 'two']) { client.write(each); got += await next(client, 'data') }
    client.end(); console.log(got); console.log('exit', await exit)`, `
    process.on('message', (m, s) => { s.write('child has it;'); s.on('data', (d) => s.write('child read ' + d + ';')) })
    process.send('ready')`) },

  'a server handed to two children, one of them killed': { prints: ['answered 8', 'b y0,b y1,b y2,b y3'], text: program(`
    const kids = [cp.fork(__filename, ['c', 'a']), cp.fork(__filename, ['c', 'b'])]
    await Promise.all(kids.map((k) => next(k, 'message')))
    const server = net.createServer(), to = await open(server)
    for (const k of kids) { k.send('server', server); await next(k, 'message') }
    // Which of them takes a connection is the system's choice in Node; the parent takes none once it has closed.
    server.close()
    const answers = []; for (let i = 0; i < 8; i++) answers.push(await ask(to, 'x' + i))
    console.log('answered', answers.filter((a, i) => /^[ab] /.test(a) && a.endsWith(' x' + i)).length)
    kids[0].kill(); await next(kids[0], 'exit'); await wait(100)
    const after = []; for (let i = 0; i < 4; i++) after.push(await ask(to, 'y' + i))
    console.log(after.join()); kids[1].kill(); await next(kids[1], 'exit')`, `
    process.on('message', (m, server) => { server.on('connection', (s) => { s.on('error', () => {}); s.once('data', (d) => s.end(process.argv[3] + ' ' + d)) }); process.send('listening') })
    process.send('ready')`) },

  'a cluster on one port': { prints: ['answered 12 by 1,2', 'kept 1 6'], text: `${COMMON}const cluster = require('cluster'), http = require('http')
let port
const get = (agent, i) => new Promise((r) => http.get({ port, host: '127.0.0.1', path: '/' + i, agent }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => r(b)) }).on('error', (e) => r(e.code)))
if (cluster.isPrimary) (async () => {
  const workers = [cluster.fork(), cluster.fork()]
  await new Promise((r) => { let n = 0; cluster.on('listening', (w, address) => { port = address.port; if (++n === 2) r() }) })
  const lone = []; for (let i = 0; i < 12; i++) lone.push(await get(false, i))
  console.log('answered', lone.filter((b, i) => b.endsWith(' /' + i)).length, 'by', [...new Set(lone.map((b) => b[0]))].sort().join())
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }), kept = []; for (let i = 0; i < 6; i++) kept.push(await get(agent, i))
  console.log('kept', new Set(kept.map((b) => b[0])).size, kept.filter((b, i) => b.endsWith(' /' + i)).length); agent.destroy()
  for (const w of workers) w.kill()
  await Promise.all(workers.map((w) => next(w, 'exit'))); console.log('END')
})()
else http.createServer((req, res) => res.end(cluster.worker.id + ' ' + req.url)).listen(0, '127.0.0.1')
` },

  'a datagram socket handed over': { prints: ['child read ping'], text: program(`
    const dgram = require('dgram'), c = cp.fork(__filename, ['c']); await next(c, 'message')
    const socket = dgram.createSocket('udp4'); await new Promise((r) => socket.bind(0, '127.0.0.1', r)); const { port } = socket.address()
    c.send('socket', socket); await next(c, 'message')
    const client = dgram.createSocket('udp4'); // Node's parent reads the socket too, and may take a datagram from its child.
    const asking = setInterval(() => client.send('ping', port, '127.0.0.1'), 50)
    console.log(String(await next(client, 'message'))); clearInterval(asking); client.close(); socket.close(); c.kill(); await next(c, 'exit')`, `
    process.on('message', (m, s) => { s.on('message', (d, from) => s.send('child read ' + d, from.port, from.address)); process.send('has it') })
    process.send('ready')`) },

  'a server on a path, on either side': { prints: ['page asks child: child read one child read two', 'page served /x', 'taken EADDRINUSE', 'closed with the child', 'nobody: ECONNREFUSED'], text: program(`
    const http = require('http'); fs.mkdirSync('run')
    const c = cp.fork(__filename, ['c']); await next(c, 'message')
    console.log('page asks child:', await ask({ path: 'run/child.sock' }, 'one'), await ask({ path: 'run/child.sock' }, 'two'))
    const server = http.createServer((req, res) => res.end('page served ' + req.url)); await new Promise((r) => server.listen('run/page.sock', r))
    c.send('go'); console.log(await next(c, 'message'))
    const twice = net.createServer(); twice.listen('run/child.sock'); console.log('taken', (await next(twice, 'error')).code)
    const held = net.connect('run/child.sock'); await next(held, 'connect'); const gone = next(c, 'exit'); c.kill('SIGKILL'); held.on('error', () => {}); held.resume(); await next(held, 'close'); console.log('closed with the child')
    // Linux lets go of what a process held in turn: the connection may close while the path is still listened on.
    await gone
    console.log('nobody:', await ask({ path: 'run/child.sock' }, 'three')); server.close()`, `
    const http = require('http')
    net.createServer((s) => { s.on('error', () => {}); s.once('data', (d) => s.end('child read ' + d)) }).listen('run/child.sock', () => process.send('ready'))
    process.on('message', () => http.get({ socketPath: 'run/page.sock', path: '/x' }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => process.send(b)) }))`) },

  'a watch of what the other side writes': { prints: ['change child; rename child; rename folder', 'change page; rename child; rename page'], text: program(`
    fs.mkdirSync('seen'); const heard = new Set(), w = fs.watch('seen', (type, name) => heard.add(type + ' ' + name))
    const c = cp.fork(__filename, ['c']); await next(c, 'message'); await wait(200)
    console.log([...heard].sort().join('; ')); w.close()
    c.send('watch'); await next(c, 'message'); fs.writeFileSync('seen/page', '1'); fs.unlinkSync('seen/child'); await wait(200)
    c.send('tell'); console.log(await next(c, 'message')); c.disconnect(); await next(c, 'exit')`, `
    fs.writeFileSync('seen/child', '1'); fs.mkdirSync('seen/folder'); const heard = new Set(); let w
    process.on('message', (m) => { if (m === 'watch') { w = fs.watch('seen', (type, name) => heard.add(type + ' ' + name)); setTimeout(() => process.send('watching'), 100) } else { w.close(); process.send([...heard].sort().join('; ')) } })
    process.send('ready')`) }
}

describe('a page and its forked child, run apart', () => {
  let at = 0
  for (const [what, { prints, text }] of Object.entries(PROGRAMS)) {
    const name = `p${String(at++)}`
    it(what, async () => {
      if (process.platform === 'linux') expect(await apart.inNode(name, text)).toEqual(prints)
      expect(await apart.inTwo(name, text)).toEqual(prints)
    }, 100_000)
  }

  it.skipIf(!hasJspi)('a watch of what a WebAssembly program it spawned makes', async () => {
    // Makes `seen/made`, in the site's files, descriptor 3.
    const maker = wasiModule({
      imports: ['path_create_directory', 'proc_exit'],
      data: [{ offset: 100, text: 'seen/made' }],
      body: (call) => [op.i32(3), op.i32(100), op.i32(9), call('path_create_directory'), call('proc_exit')]
    })
    const heard = await apart.inTwo('spawned', program(`
      fs.mkdirSync('seen'); const heard = [], w = fs.watch('seen', (type, name) => heard.push(type + ' ' + name))
      const c = cp.spawn('/maker'); console.log('exit', await next(c, 'exit')); await wait(200); w.close(); console.log(heard.join())`, ''), { 'maker.wasm': maker })
    expect(heard).toEqual(['exit 0', 'rename made'])
  }, 100_000)
})
