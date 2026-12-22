import { describe, expect, it, beforeAll } from 'vitest'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import * as http2 from '../../polyfills/http2.js'

beforeAll(() => {
  ;(globalThis as any).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

describe('smoke', () => {
  it('echoes over h2c, shim to shim', async () => {
    const server: any = http2.createServer()
    server.on('error', (e: Error) => { throw e })
    server.on('stream', (stream: any, headers: any) => {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => {
        stream.respond({ ':status': 200, 'x-path': headers[':path'] })
        stream.end(Buffer.concat(chunks))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const client: any = http2.connect(`http://127.0.0.1:${server.address().port}`)
    const body = Buffer.alloc(300000, 7)
    const request = client.request({ ':path': '/p', ':method': 'POST' })
    request.end(body)
    const got: Buffer[] = []
    let status: any
    request.on('response', (h: any) => { status = h[':status'] })
    request.on('data', (c: Buffer) => got.push(c))
    await new Promise<void>((resolve, reject) => { request.on('end', resolve); request.on('error', reject); client.on('error', reject) })
    expect(status).toBe(200)
    expect(Buffer.concat(got).equals(body)).toBe(true)
    client.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }, 10000)
})
