import { it, vi } from 'vitest'
import * as nodeHttps from 'node:https'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { listenSecureViaReal } from '../../http2/tests/support/real-tls.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'

const get = async (port: number): Promise<number> => await new Promise((resolve, reject) => {
  nodeHttps.get({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, agent: false }, (res) => {
    let n = 0
    res.on('data', (d: Buffer) => { n += d.length }); res.on('end', () => { resolve(n) })
  }).on('error', reject)
})

it('measures', async () => {
  vi.resetModules()
  ;(globalThis as { orivon?: unknown }).orivon = { net: { listen: listenViaRealSocket(), listenSecure: listenSecureViaReal } }
  const https = await import('../../http/https.js')
  const big = Buffer.alloc(10 << 20, 1); const small = Buffer.alloc(1024, 1)
  const { Buffer: Page } = await import('buffer')
  const pbig = Page.alloc(10 << 20, 1); const psmall = Page.alloc(1024, 1)
  void big; void small
  const server = https.createServer({ key: certs.SERVER_KEY, cert: certs.SERVER_CERT }, (req: any, res: any) => { res.end(req.url === '/big' ? pbig : psmall) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  await get(port)
  const count = 300
  let t = performance.now()
  for (let i = 0; i < count; i++) await get(port)
  const rate = count / ((performance.now() - t) / 1000)
  const fetchBig = async (): Promise<number> => await new Promise((resolve, reject) => {
    nodeHttps.get({ port, host: '127.0.0.1', path: '/big', servername: 'localhost', ca: certs.CA, agent: false }, (res) => {
      let n = 0; res.on('data', (d: Buffer) => { n += d.length }); res.on('end', () => { resolve(n) })
    }).on('error', reject)
  })
  await fetchBig()
  t = performance.now()
  for (let i = 0; i < 10; i++) if (await fetchBig() !== 10 << 20) throw new Error('short')
  const mbs = 100 / ((performance.now() - t) / 1000)
  console.log(`BENCH handshake+1KiB ${rate.toFixed(0)}/s, 10MiB ${mbs.toFixed(0)} MiB/s`)
  server.close()
}, 300_000)
