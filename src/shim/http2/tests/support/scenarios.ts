// The exchanges ../beside-node.test.ts runs. Each takes the module that is the client, the module that is the server, and
// reports what both ends saw, with nothing that may differ between two runs of Node itself (ports, dates, chunk sizes).

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

type H2 = any
export interface Context { cert: string, key: string, https: typeof import('node:https') }
export type Scenario = (client: H2, server: H2, context: Context) => Promise<unknown>

const digest = (data: Buffer): string => `${data.length}:${createHash('sha256').update(data).digest('hex').slice(0, 16)}`
const pattern = (length: number): Buffer => {
  const data = Buffer.alloc(length)
  for (let at = 0; at < length; at++) data[at] = (at * 31 + (at >> 8)) & 0xff
  return data
}

export const body = (stream: any): Promise<Buffer> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = []
  stream.on('data', (chunk: Buffer) => chunks.push(chunk))
  stream.on('end', () => resolve(Buffer.concat(chunks)))
  stream.on('error', reject)
})

const event = (emitter: any, name: string): Promise<any[]> => new Promise((resolve) => emitter.once(name, (...args: any[]) => resolve(args)))

const headerNames = (headers: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(headers)) if (name !== 'date') out[name] = value
  return out
}

const errorOf = (error: any): unknown => error === undefined || error === null ? error : [error.name, error.code, error.message]

/** A server of `module` on a loopback port and a session of `clientModule` to it, both closed afterwards. */
async function pair<T> (clientModule: H2, serverModule: H2, setup: (server: any) => void, run: (session: any, server: any) => Promise<T>, options: { server?: object, client?: object, secure?: Context } = {}): Promise<T> {
  const server = options.secure === undefined
    ? serverModule.createServer(options.server ?? {})
    : serverModule.createSecureServer({ cert: options.secure.cert, key: options.secure.key, ...options.server })
  setup(server)
  server.on('sessionError', () => {})
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const scheme = options.secure === undefined ? 'http' : 'https'
  const session = clientModule.connect(`${scheme}://localhost:${String(server.address().port)}`, {
    ...(options.secure === undefined ? {} : { ca: options.secure.cert }), ...options.client
  })
  session.on('error', () => {})
  try {
    return await run(session, server)
  } finally {
    if (!session.destroyed) session.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function response (stream: any): Promise<{ headers: unknown, body: string, trailers: unknown, code: number }> {
  let headers: unknown
  let trailers: unknown
  stream.on('response', (value: Record<string, unknown>) => { headers = headerNames(value) })
  stream.on('trailers', (value: Record<string, unknown>) => { trailers = headerNames(value) })
  const data = await body(stream)
  return { headers, body: digest(data), trailers, code: stream.rstCode }
}

export const SCENARIOS: Record<string, Scenario> = {
  'echoes bodies over many flow-control windows': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any, headers: any) => {
      void body(stream).then((data) => {
        stream.respond({ ':status': 200, 'x-got': digest(data), 'x-method': headers[':method'], 'x-scheme': headers[':scheme'], 'set-cookie': ['a=1', 'b=2'], 'x-multi': ['1', '2'] })
        stream.end(pattern(3_000_000))
      })
    })
  }, async (session) => {
    const stream = session.request({ ':method': 'POST', 'x-multi': ['3', '4'], cookie: ['c=3', 'd=4'] })
    stream.end(pattern(2_000_000))
    return await response(stream)
  }),

  'serves 200 concurrent streams': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any, headers: any) => {
      stream.respond({ ':status': 200 })
      stream.write(headers[':path'])
      setTimeout(() => stream.end('.done'), 5)
    })
  }, async (session) => {
    const all = await Promise.all(Array.from({ length: 200 }, async (_, at) => {
      const data = await body(session.request({ ':path': `/${String(at)}` }))
      return data.toString()
    }))
    return { count: all.length, first: all.slice(0, 3), last: all.slice(-3), maximum: session.remoteSettings.maxConcurrentStreams }
  }),

  'sends trailers both ways': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      let got: unknown
      stream.on('trailers', (trailers: any) => { got = headerNames(trailers) })
      void body(stream).then(() => {
        stream.respond({ ':status': 200 }, { waitForTrailers: true })
        stream.on('wantTrailers', () => stream.sendTrailers({ 'x-server-trailer': 'ok', 'x-client-trailers': JSON.stringify(got) }))
        stream.end('body')
      })
    })
  }, async (session) => {
    const stream = session.request({ ':method': 'POST' }, { waitForTrailers: true })
    stream.on('wantTrailers', () => stream.sendTrailers({ 'x-client-trailer': 'yes' }))
    stream.end('up')
    return await response(stream)
  }),

  'pushes a stream': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      stream.pushStream({ ':path': '/pushed' }, (error: unknown, push: any, headers: any) => {
        if (error !== null) throw error
        push.respond({ ':status': 201, 'x-path': headers[':path'] })
        push.end('pushed body')
      })
      stream.respond({ ':status': 200 })
      stream.end('main')
    })
  }, async (session) => {
    const pushed = new Promise<unknown>((resolve) => {
      session.on('stream', (push: any, headers: any) => {
        let answered: unknown
        push.on('push', (value: any) => { answered = headerNames(value) })
        void body(push).then((data) => resolve({ path: headers[':path'], method: headers[':method'], answered, data: data.toString(), idIsEven: push.id % 2 === 0 }))
      })
    })
    const main = await response(session.request())
    return { main, pushed: await pushed }
  }),

  'resets a stream with each code, from either end': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any, headers: any) => {
      const [, from, code] = (headers[':path'] as string).split('/')
      stream.on('error', () => {})
      if (from === 'server') {
        stream.close(Number(code))
        return
      }
      stream.respond({ ':status': 200 })
      stream.write('x')
    })
  }, async (session) => {
    const results: unknown[] = []
    for (const code of [0, 1, 2, 3, 5, 7, 8, 11, 13]) {
      for (const from of ['server', 'client']) {
        const stream = session.request({ ':path': `/${from}/${String(code)}` }, { endStream: false })
        let failure: unknown
        stream.on('error', (error: unknown) => { failure = errorOf(error) })
        if (from === 'client') stream.on('response', () => stream.close(code))
        stream.resume()
        await event(stream, 'close')
        results.push([from, code, stream.rstCode, stream.aborted, failure])
      }
    }
    return results
  }),

  'destroys a stream with an error': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      stream.on('error', () => {})
      stream.destroy(new Error('boom'))
    })
  }, async (session) => {
    const stream = session.request()
    let failure: unknown
    stream.on('error', (error: unknown) => { failure = errorOf(error) })
    stream.resume()
    await event(stream, 'close')
    return { failure, code: stream.rstCode }
  }),

  'closes gracefully with a GOAWAY while a stream is open': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      stream.respond({ ':status': 200 })
      stream.write('first ')
      stream.session.close()
      setTimeout(() => stream.end('second'), 20)
    })
  }, async (session) => {
    const goaway = event(session, 'goaway')
    const closed = event(session, 'close')
    const stream = session.request()
    const data = await body(stream)
    const [code, last] = await goaway
    let refused: unknown
    try { session.request() } catch (error) { refused = errorOf(error) }
    await closed
    return { data: data.toString(), code, last, refused: (refused as unknown[])?.[1], destroyed: session.destroyed }
  }),

  'sends a GOAWAY with a code and data, and fails the open stream': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      stream.on('error', () => {})
      const session = stream.session
      session.on('error', () => {})
      session.goaway(11, 0, Buffer.from('calm'))
      setTimeout(() => session.destroy(), 30)
    })
  }, async (session) => {
    const goaway = event(session, 'goaway')
    let sessionError: unknown
    session.on('error', (error: unknown) => { sessionError = errorOf(error) })
    const closed = event(session, 'close')
    const stream = session.request()
    let streamError: unknown
    stream.on('error', (error: unknown) => { streamError = errorOf(error) })
    stream.resume()
    const streamClosed = event(stream, 'close')
    const [code, , data] = await goaway
    await Promise.all([streamClosed, closed])
    return { code, data: String(data), sessionError, streamError, rst: stream.rstCode }
  }),

  'times out a stream and a session': (client, server) => pair(client, server, (s) => {
    s.on('stream', () => {})
  }, async (session) => {
    const stream = session.request()
    stream.on('error', () => {})
    await new Promise<void>((resolve) => stream.setTimeout(30, resolve))
    stream.close(8)
    await event(stream, 'close')
    await new Promise<void>((resolve) => session.setTimeout(30, resolve))
    return { code: stream.rstCode, destroyed: session.destroyed }
  }),

  'answers pings and settings': (client, server) => {
    let serverSide: any
    return pair(client, server, (s) => {
      s.on('session', (session: any) => { serverSide = session })
      s.on('stream', (stream: any) => { stream.respond({ ':status': 204 }); stream.end() })
    }, async (session) => {
      await response(session.request())
      const ping = await new Promise<unknown>((resolve) => session.ping(Buffer.from('12345678'), (error: unknown, duration: number, payload: Buffer) => resolve([error, typeof duration, payload.toString()])))
      const back = await new Promise<unknown>((resolve) => serverSide.ping((error: unknown, _duration: number, payload: Buffer) => resolve([error, payload.length])))
      const changed = event(serverSide, 'remoteSettings')
      const acked = await new Promise<unknown>((resolve) => session.settings({ initialWindowSize: 100_000, maxConcurrentStreams: 7, customSettings: { 1244: 5 } }, (error: unknown, settings: any) => resolve([error, settings.initialWindowSize, settings.maxConcurrentStreams])))
      const [seen] = await changed
      return {
        ping, back, acked, seen: [seen.initialWindowSize, seen.maxConcurrentStreams],
        local: session.localSettings, remote: session.remoteSettings,
        state: Object.keys(session.state).sort(), type: [session.type, serverSide.type], alpn: [session.alpnProtocol, session.encrypted]
      }
    })
  },

  'reports the errors of bad arguments as Node does': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      const seen: unknown[] = []
      for (const call of [
        () => stream.respond({ ':status': 101 }),
        () => stream.respond({ ':status': 200, connection: 'close' }),
        () => stream.respond({ ':path': '/' }),
        () => stream.additionalHeaders({ ':status': 200 }),
        () => stream.sendTrailers({})
      ]) {
        try { call(); seen.push('no throw') } catch (error) { seen.push(errorOf(error)) }
      }
      stream.respond({ ':status': 200 })
      try { stream.respond() } catch (error) { seen.push(errorOf(error)) }
      stream.end(JSON.stringify(seen))
    })
  }, async (session) => {
    const thrown: unknown[] = []
    for (const call of [
      () => session.request({ ':status': 200 }),
      () => session.request({ 'bad header': 'x' }),
      () => session.request({ te: 'gzip' }),
      () => session.request({ ':path': ['/a', '/b'] }),
      () => session.ping(Buffer.alloc(3), () => {}),
      () => session.settings({ maxFrameSize: 1 }),
      () => session.request({ ':method': 'CONNECT', ':path': '/' }),
      () => session.setNextStreamID('x'),
      () => session.goaway('x')
    ]) {
      try {
        const made: any = call()
        made?.on?.('error', () => {})
        thrown.push('no throw')
      } catch (error) { thrown.push(errorOf(error)) }
    }
    const data = await body(session.request())
    return { thrown, server: JSON.parse(data.toString()) }
  }),

  'sends informational headers and the continue of an expectation': (client, server) => pair(client, server, (s) => {
    s.on('request', (request: any, result: any) => {
      result.writeEarlyHints({ link: '</style.css>; rel=preload; as=style' })
      void body(request).then((data) => result.end(data))
    })
  }, async (session) => {
    const stream = session.request({ ':method': 'POST', expect: '100-continue' })
    const informational: unknown[] = []
    stream.on('headers', (headers: any) => informational.push(headerNames(headers)))
    stream.on('continue', () => { informational.push('continue'); stream.end('after continue') })
    return { reply: await response(stream), informational }
  }),

  'serves the compatibility API': (client, server) => pair(client, server, (s) => {
    s.on('request', (request: any, result: any) => {
      if (request.url === '/push') {
        result.createPushResponse({ ':path': '/extra' }, (error: unknown, push: any) => {
          if (error !== null) throw error
          push.end('extra')
          result.end('with push')
        })
        return
      }
      void body(request).then((data) => {
        const seen = {
          method: request.method, url: request.url, version: request.httpVersion, authority: request.authority.startsWith('localhost:'),
          header: request.headers['x-one'], raw: request.rawHeaders.includes('X-One') || request.rawHeaders.includes('x-one'), body: data.toString()
        }
        result.statusCode = 201
        result.setHeader('x-set', 'a')
        result.appendHeader?.('x-set', 'b')
        result.setHeader('x-gone', 'x')
        result.removeHeader('x-gone')
        result.writeHead(202, { 'x-head': 'h' })
        result.write(JSON.stringify(seen))
        result.addTrailers({ 'x-tail': 't' })
        result.end(undefined, undefined, () => {})
      })
    })
  }, async (session) => {
    session.on('stream', (push: any) => { push.resume() })
    const stream = session.request({ ':method': 'PUT', ':path': '/compat?q=1', 'x-one': '1' })
    stream.end('sent')
    const main = await response(stream)
    const withPush = await response(session.request({ ':path': '/push' }))
    return { main, withPush }
  }),

  'speaks https with ALPN h2': (client, server, context) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      stream.respond({ ':status': 200, 'x-alpn': String(stream.session.socket.alpnProtocol), 'x-encrypted': String(stream.session.encrypted) })
      stream.end('secure')
    })
  }, async (session) => {
    const origins = session.originSet
    const reply = await response(session.request())
    return { reply, alpn: session.alpnProtocol, encrypted: session.encrypted, origins: (session.originSet ?? []).length, before: origins }
  }, { secure: context }),

  'answers an HTTP/1.1 client when allowHTTP1 is set': async (client, server, context) => {
    const app = server.createSecureServer({ cert: context.cert, key: context.key, allowHTTP1: true }, (request: any, result: any) => {
      result.writeHead(200, { 'content-type': 'text/plain' })
      result.end(`${String(request.httpVersion)} ${String(request.url)}`)
    })
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve))
    const port = app.address().port
    const viaHttp1 = await new Promise<string>((resolve, reject) => {
      context.https.get({ host: 'localhost', port, path: '/one', ca: context.cert, agent: false }, (reply) => {
        void body(reply).then((data) => resolve(data.toString()))
      }).on('error', reject)
    })
    const session = client.connect(`https://localhost:${String(port)}`, { ca: context.cert })
    const viaHttp2 = (await body(session.request({ ':path': '/two' }))).toString()
    session.close()
    await new Promise<void>((resolve) => app.close(() => resolve()))
    return { viaHttp1, viaHttp2 }
  },

  'sends ORIGIN and ALTSVC frames': (client, server, context) => pair(client, server, (s) => {
    s.on('session', (session: any) => {
      session.origin('https://example.org', 'https://other.example:8443')
    })
    s.on('stream', (stream: any) => {
      stream.session.altsvc('h2=":8000"', stream.id)
      stream.respond({ ':status': 200 })
      stream.end()
    })
  }, async (session) => {
    const origin = event(session, 'origin')
    const altsvc = event(session, 'altsvc')
    await response(session.request())
    const [origins] = await origin
    const [alt, , id] = await altsvc
    return { origins, alt, id }
  }, { secure: context }),

  'refuses a stream past the concurrency limit': (client, server) => pair(client, server, (s) => {
    s.on('stream', (stream: any) => {
      stream.respond({ ':status': 200 })
      setTimeout(() => stream.end('ok'), 20)
    })
  }, async (session) => {
    await event(session, 'remoteSettings')
    const all = await Promise.all(Array.from({ length: 5 }, async () => (await body(session.request())).toString()))
    return { all, limit: session.remoteSettings.maxConcurrentStreams }
  }, { server: { settings: { maxConcurrentStreams: 2 } } })
}
