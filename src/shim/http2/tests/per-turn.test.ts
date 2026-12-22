// One event of the session per turn of the loop, beside Node: code that subscribes again after each event sees every one
// of them, and a GOAWAY that arrives with the last response is heard. Each exchange runs 200 times.

import { once } from 'node:events'
import * as nodeHttp2 from 'node:http2'
import { beforeAll, describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

const RUNS = 200
const PAIRS = [
  { name: 'shim client, Node server', client: shim, server: nodeHttp2 },
  { name: 'Node client, shim server', client: nodeHttp2, server: shim },
  { name: 'shim client, shim server', client: shim, server: shim }
] as const

const BODY = Buffer.alloc(100_000, 'x')

interface Exchange {
  serve: (stream: any) => void
  run: (session: any) => Promise<string>
}

/** The bytes read by subscribing to 'data' again after each event: any event emitted in between is missed. */
async function oneAtATime (stream: any): Promise<number> {
  let ended = false
  const end = once(stream, 'end').then(() => { ended = true; return [] as Buffer[] })
  let total = 0
  while (!ended) {
    const [chunk] = await Promise.race([once(stream, 'data') as Promise<Buffer[]>, end])
    total += chunk?.length ?? 0
  }
  return total
}

async function iterated (stream: any): Promise<number> {
  let total = 0
  for await (const chunk of stream) {
    await null
    total += (chunk as Buffer).length
  }
  return total
}

const respondWithBody = (stream: any): void => { stream.respond(); stream.end(BODY) }

const EXCHANGES: Record<string, Exchange> = {
  "a response read with once(stream, 'data') in a loop": {
    serve: respondWithBody,
    run: async (session) => String(await oneAtATime(session.request()))
  },
  'a response read after awaiting its headers': {
    serve: respondWithBody,
    run: async (session) => {
      const stream = session.request()
      await once(stream, 'response')
      return String(await oneAtATime(stream))
    }
  },
  'a request body read by the server one event at a time': {
    serve: (stream) => { void oneAtATime(stream).then((total) => { stream.respond(); stream.end(String(total)) }) },
    run: async (session) => {
      const stream = session.request({ ':method': 'POST' })
      stream.end(BODY)
      let text = ''
      for await (const chunk of stream.setEncoding('utf8')) text += chunk as string
      return text
    }
  },
  'a response read with for await': {
    serve: respondWithBody,
    run: async (session) => String(await iterated(session.request()))
  },
  'a server that closes its session as its response finishes, to a client that closes too': {
    serve: (stream) => { stream.respond(); stream.end('ok'); stream.session.close() },
    run: async (session) => {
      let goaway = 'no GOAWAY'
      let body = ''
      session.on('goaway', (code: number, last: number) => { goaway = `GOAWAY ${code} ${last}` })
      const closed = once(session, 'close')
      const stream = session.request()
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => { body += chunk })
      stream.on('end', () => { session.close() })
      await closed
      return `${goaway}, ${body}`
    }
  },
  'a server that closes its session once its response is written': {
    serve: (stream) => { stream.respond(); stream.on('finish', () => { stream.session.close() }); stream.end() },
    run: async (session) => {
      let goaway = 'no GOAWAY'
      session.on('goaway', (code: number) => { goaway = `GOAWAY ${code}` })
      const closed = once(session, 'close')
      const stream = session.request()
      stream.on('end', () => { session.close() })
      stream.end()
      stream.resume()
      await closed
      return goaway
    }
  }
}

async function outcomes (clientModule: any, serverModule: any, exchange: Exchange): Promise<string[]> {
  const server = serverModule.createServer()
  server.on('stream', exchange.serve)
  server.on('sessionError', () => {})
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const seen = new Set<string>()
  try {
    for (let i = 0; i < RUNS; i++) {
      const session = clientModule.connect(`http://127.0.0.1:${String(server.address().port)}`)
      session.on('error', () => {})
      seen.add(await exchange.run(session))
      if (!session.destroyed) session.close()
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return [...seen].sort()
}

for (const [name, exchange] of Object.entries(EXCHANGES)) {
  describe(name, () => {
    let expected: string[]
    beforeAll(async () => { expected = await outcomes(nodeHttp2, nodeHttp2, exchange) }, 120_000)
    it.each(PAIRS)('$name', async ({ client, server }) => {
      expect(await outcomes(client, server, exchange)).toEqual(expected)
    }, 180_000)
  })
}
