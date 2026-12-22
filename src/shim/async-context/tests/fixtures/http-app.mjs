// The shim's own http server over sockets, behind a keep-alive client of Node's: what each request's code reads.
import http from 'http'
import { AsyncLocalStorage } from 'async_hooks'

const nodeHttp = process.getBuiltinModule('node:http')
const als = new AsyncLocalStorage()
const result = {}
const pause = () => new Promise((r) => setTimeout(r, Math.random() * 3))

async function serve (name, handler, size = 70000) {
  const atEntry = []
  const server = http.createServer((q, s) => { atEntry.push(als.getStore() ?? null); handler(q, s) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const agent = new nodeHttp.Agent({ keepAlive: true, maxSockets: 2 })
  const { port } = server.address()
  const got = await Promise.all(Array.from({ length: 30 }, (_, i) => new Promise((resolve, reject) => {
    const q = nodeHttp.request({ port, agent, method: 'POST', headers: { 'x-id': i } }, (r) => { let t = ''; r.on('data', (c) => { t += c }); r.on('end', () => resolve(t)) })
    q.on('error', reject)
    q.write('a'.repeat(size))
    setTimeout(() => q.end('b'), 1)
  })))
  result[name] = { right: got.filter((t, i) => t === `${i},${i},${i}`).length, enteredWithAnothers: atEntry.filter((v) => v !== null).length }
  agent.destroy()
  server.close()
}

const body = async (q) => { let n = 0; for await (const c of q) n += c.length; return n }
await serve('run', (q, s) => als.run(q.headers['x-id'], async () => { const a = als.getStore(); await body(q); const b = als.getStore(); await pause(); s.end([a, b, als.getStore()].join()) }))
await serve('enterWith', async (q, s) => { als.enterWith(q.headers['x-id']); const a = als.getStore(); await body(q); const b = als.getStore(); await pause(); s.end([a, b, als.getStore()].join()) })
await serve('a slow reader of a long body', (q, s) => als.run(q.headers['x-id'], async () => { const a = als.getStore(); for await (const c of q) if (Math.random() < 0.2) await pause(); const b = als.getStore(); s.end([a, b, als.getStore()].join()) }), 900000)
await serve('data and end events', (q, s) => als.run(q.headers['x-id'], () => { q.on('data', () => {}); q.on('end', () => { setTimeout(() => s.end([q.headers['x-id'], q.headers['x-id'], als.getStore()].join()), 1) }) }))
process.stdout.write(JSON.stringify(result), () => process.exit(0))
