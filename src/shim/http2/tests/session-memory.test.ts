// What a session counts against `maxSessionMemory` is given back with the stream that held it.

import * as nodeHttp2 from 'node:http2'
import { beforeAll, describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

describe('a stream cancelled with its answer still queued', () => {
  it('does not stay counted against the session, so later streams are answered', async () => {
    const server: any = shim.createServer({ maxSessionMemory: 1 })
    server.on('stream', (stream: any) => {
      stream.on('error', () => {})
      stream.respond()
      stream.end(Buffer.alloc(400_000, 'a'))
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const session: any = nodeHttp2.connect(`http://127.0.0.1:${server.address().port}`, { settings: { initialWindowSize: 1024 } })
    session.on('error', () => {})
    try {
      for (let i = 0; i < 6; i++) {
        const stream = session.request({ ':path': '/' })
        stream.on('error', () => {})
        await new Promise<void>((resolve) => { stream.on('response', () => resolve()).on('close', () => resolve()) })
        const closed = new Promise<void>((resolve) => { if (stream.closed) resolve(); else stream.on('close', () => resolve()) })
        stream.close(nodeHttp2.constants.NGHTTP2_CANCEL)
        await closed
      }
      const last = session.request({ ':path': '/' })
      const status = await new Promise((resolve) => {
        last.on('response', (headers: Record<string, unknown>) => resolve(headers[':status']))
        last.on('error', (error: Error) => resolve(error.message))
      })
      expect(status).toBe(200)
      last.close()
    } finally {
      session.destroy()
      server.close()
    }
  })
})
