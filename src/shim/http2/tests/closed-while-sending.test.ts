// A stream the app closed while it still had something to send: the session asks for that data once and goes on.

import * as nodeHttp2 from 'node:http2'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as shim from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { SessionHandle } from '../binding.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

afterEach(() => { vi.restoreAllMocks() })

/** Fails, in place of never returning, when a send keeps asking for the data of one stream. */
function boundReads (): void {
  const read = SessionHandle.prototype.dataRead
  let calls = 0
  vi.spyOn(SessionHandle.prototype, 'dataRead').mockImplementation(function (this: SessionHandle, ...args) {
    if (++calls > 1000) throw new Error('the session never stops asking for data')
    return read.apply(this, args)
  })
}

async function exchange (serve: (stream: any) => void, ask: (session: any) => Promise<string>, settings: nodeHttp2.Settings = {}): Promise<string> {
  const server: any = shim.createServer()
  server.on('stream', serve)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const session: any = nodeHttp2.connect(`http://127.0.0.1:${server.address().port}`, { settings })
  try {
    return await ask(session)
  } finally {
    session.destroy()
    server.close()
  }
}

/** The body a request is answered with, and how its stream ended. */
async function answer (stream: any): Promise<string> {
  let body = ''
  stream.on('error', () => {})
  stream.setEncoding('utf8').on('data', (chunk: string) => { body += chunk })
  await new Promise<void>((resolve) => { stream.on('close', () => resolve()) })
  return `${body}|${stream.rstCode as number}`
}

describe('a stream closed while it is ending', () => {
  it('sends what was written and ends cleanly, when the request was read first', async () => {
    boundReads()
    const got = await exchange((stream) => {
      stream.on('data', () => {})
      stream.on('end', () => {
        stream.respond()
        stream.write('body', () => {
          setImmediate(() => {
            stream.end()
            stream.close()
          })
        })
      })
    }, async (session) => {
      const stream = session.request({ ':method': 'POST' })
      stream.end('question')
      return await answer(stream)
    })
    expect(got).toBe('body|0')
  }, 5000)

  it('is reset, and does not hang the session, when the peer opens its window after the app destroyed it', async () => {
    boundReads()
    let destroyed!: () => void
    const gone = new Promise<void>((resolve) => { destroyed = resolve })
    const got = await exchange((stream) => {
      stream.on('error', () => {})
      stream.respond()
      stream.end('held back')
      stream.close()
      setImmediate(() => { stream.destroy(); destroyed() })
    }, async (session) => {
      const stream = session.request()
      const done = answer(stream)
      await gone
      await new Promise((resolve) => setTimeout(resolve, 50))
      session.settings({ initialWindowSize: 65535 })
      return await done
    }, { initialWindowSize: 0 })
    expect(got).not.toBe('held back|0')
    expect(got.startsWith('|')).toBe(true)
  }, 5000)
})
