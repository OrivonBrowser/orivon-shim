// A server's ORIGIN frames add to a client session's origin set up to a bound.

import * as nodeHttp2 from 'node:http2'
import { beforeAll, describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/http2.js'
import { connectSecureViaReal } from './support/real-tls.js'
import { CERT, KEY } from './support/cert.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connectSecure: connectSecureViaReal } }
})

describe('a client session\'s origin set', () => {
  it('takes a server\'s origins, and no more than a bound however many it names', async () => {
    const server = nodeHttp2.createSecureServer({ key: KEY, cert: CERT })
    server.on('session', (session) => {
      for (let batch = 0; batch < 12; batch++) session.origin(...Array.from({ length: 100 }, (_, i) => `https://h${batch}-${i}.test`))
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const session: any = shim.connect(`https://localhost:${(server.address() as { port: number }).port}`, { ca: CERT })
    let heard = 0
    await new Promise<void>((resolve, reject) => {
      session.on('error', reject)
      session.on('origin', () => { if (++heard === 12) resolve() })
    })
    expect(session.originSet).toContain('https://h0-0.test')
    expect(session.originSet).toHaveLength(1024)
    session.destroy()
    server.close()
  })
})
