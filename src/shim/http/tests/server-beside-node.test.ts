// The same exchange on Node's own http.Server and on the shim's, case by case: what the peer reads and what the app is
// told have to be the same. The cases are what Node's test-http-* set found.

import * as nodeHttp from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { IncomingMessage } from '../message.js'
import { createServer, kListen } from '../server.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { rawExchange } from '../../tests/support/http-server-harness.js'

type Any = any
type Options = Record<string, unknown>
interface Case {
  readonly name: string
  readonly options?: Options
  readonly script: string | readonly string[]
  readonly timeoutMs?: number
  /** Sets the server up; what it pushes to `told` is compared too. */
  readonly serve: (server: Any, told: unknown[]) => void
}

const GET = (path: string, extra = ''): string => `GET ${path} HTTP/1.1\r\nHost: x\r\n${extra}\r\n`
const code = (run: () => unknown): string => { try { run(); return 'none' } catch (error) { return `${(error as { code: string }).code}: ${(error as Error).message}` } }

const cases: readonly Case[] = [
  {
    name: 'pipelined requests run side by side and are answered in order',
    script: GET('/1') + GET('/2') + GET('/3', 'Connection: close\r\n'),
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => {
        told.push(`start ${String(req.url)}`)
        setTimeout(() => { told.push(`end ${String(req.url)}`); res.end(req.url) }, req.url === '/1' ? 80 : 10)
      })
    }
  },
  {
    name: 'garbage behind a request nobody answered is a 400',
    script: `${GET('/')}\r\n\r\nhello world`,
    serve: (server) => { server.on('request', () => {}) }
  },
  {
    name: 'a queued response destroyed takes the connection down at its turn',
    script: GET('/1') + GET('/2') + GET('/3'),
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => {
        told.push(req.url)
        if (req.url === '/2') res.destroy()
        else setTimeout(() => res.end(req.url), 30)
      })
    }
  },
  {
    name: 'maxRequestsPerSocket is advertised, and what is over it is dropped with a 503',
    script: GET('/1') + GET('/2') + GET('/3'),
    serve: (server, told) => {
      server.maxRequestsPerSocket = 2
      server.on('dropRequest', (req: Any) => told.push(`dropped ${String(req.url)}`))
      server.on('request', (req: Any, res: Any) => { res.end(req.url) })
    }
  },
  {
    name: 'a Keep-Alive header of the app is the only one',
    script: GET('/'),
    serve: (server) => { server.on('request', (_req: Any, res: Any) => { res.setHeader('Keep-Alive', 'timeout=50'); res.end('x') }) }
  },
  {
    name: 'a 204 asked to be chunked has no body and closes the connection',
    script: GET('/'),
    serve: (server) => { server.on('request', (_req: Any, res: Any) => { res.writeHead(204, { 'Transfer-Encoding': 'chunked' }); res.end() }) }
  },
  {
    name: 'setHeaders keeps every set-cookie of a Headers',
    script: GET('/'),
    serve: (server) => {
      server.on('request', (_req: Any, res: Any) => {
        res.setHeaders(new Headers([['set-cookie', 'a=1'], ['set-cookie', 'b=2'], ['x-one', '1']]))
        res.end('x')
      })
    }
  },
  {
    name: 'a body that does not fit its declared length, one that is not allowed, and trailers without chunks throw',
    options: { rejectNonStandardBodyWrites: true },
    script: [GET('/length'), GET('/trailer'), GET('/none')],
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => {
        told.push(code(() => res.getHeader(1)), code(() => res.setHeaders([])))
        if (req.url === '/length') {
          res.strictContentLength = true
          res.writeHead(200, { 'content-length': 5 })
          told.push(code(() => res.write('too long')), code(() => res.end('abc')))
          res.end('hello')
        } else if (req.url === '/trailer') {
          res.setHeader('content-length', 1)
          res.setHeader('trailer', 'x')
          told.push(code(() => res.writeHead(200)))
          res.removeHeader('trailer')
          res.end('x')
        } else {
          res.writeHead(204)
          told.push(code(() => res.write('x')))
          res.end()
        }
      })
    }
  },
  {
    name: 'a request nobody read ends and closes after its response',
    script: GET('/', 'Connection: close\r\n'),
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => {
        for (const event of ['end', 'close']) req.on(event, () => told.push(`req ${event}`))
        for (const event of ['finish', 'close']) res.on(event, () => told.push(`res ${event}`))
        res.end('x')
      })
    }
  },
  {
    name: 'a body nobody read is dropped once answered, and the next request is served',
    script: [`POST /1 HTTP/1.1\r\nHost: x\r\nContent-Length: 300000\r\n\r\n${'a'.repeat(100000)}`, 'a'.repeat(200000), GET('/2', 'Connection: close\r\n')],
    timeoutMs: 2500,
    serve: (server, told) => { server.on('request', (req: Any, res: Any) => { told.push(req.url); setTimeout(() => res.end(req.url), 60) }) }
  },
  {
    name: 'a reader that paused itself keeps its body when the response finishes',
    script: 'POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 1\r\n\r\na',
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => {
        res.on('close', () => told.push('close'))
        res.on('finish', () => told.push('finish', req._dumped))
        req.once('data', () => { req.pause(); res.end('x') })
      })
    }
  },
  {
    name: 'a response written after the socket ended never finishes',
    script: GET('/'),
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => {
        res.on('close', () => told.push('close'))
        res.on('finish', () => told.push('finish'))
        req.socket.end()
        setImmediate(() => { res.end('late') })
      })
    }
  },
  {
    name: 'early hints with a link, and none for hints without',
    script: GET('/', 'Connection: close\r\n'),
    serve: (server, told) => {
      server.on('request', (_req: Any, res: Any) => {
        res.writeEarlyHints({ link: [] })
        res.writeEarlyHints({ 'x-a': '1' })
        res.writeEarlyHints({ link: ['</a.css>; rel=preload', '</b.js>; rel=preload'], 'x-a': '1' })
        told.push(code(() => res.writeEarlyHints({ link: 'bad' })), code(() => res.writeEarlyHints('x')))
        res.end('x')
      })
    }
  },
  {
    name: 'what follows a refused request is refused again, until the app closes the socket',
    script: ['*', '*', '*'],
    serve: (server, told) => {
      server.on('clientError', (error: Any, socket: Any) => {
        told.push(`${String(error.code)} ${String(error.rawPacket)}`)
        if (told.length === 3) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      })
    }
  },
  {
    name: 'a socket the server refused fails with the parser\'s error',
    script: 'FOO /\r\n',
    serve: (server, told) => { server.on('connection', (socket: Any) => socket.on('error', (error: Any) => told.push(error.code, error.bytesParsed))) }
  },
  {
    name: 'a silent connection is refused after requestTimeout when headersTimeout is 0',
    options: { headersTimeout: 0, requestTimeout: 100, connectionsCheckingInterval: 30 },
    script: [],
    timeoutMs: 1500,
    serve: () => {}
  },
  {
    name: 'a final status instead of 100 Continue closes the connection',
    script: 'POST / HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 1\r\n\r\n',
    serve: (server) => { server.on('checkContinue', (_req: Any, res: Any) => { res.writeHead(403); res.end() }) }
  },
  {
    name: 'shouldUpgradeCallback decides which requests are upgraded',
    options: { shouldUpgradeCallback: (req: Any) => req.url === '/yes' },
    script: [GET('/no', 'Connection: Upgrade\r\nUpgrade: ws\r\n'), GET('/yes', 'Connection: Upgrade\r\nUpgrade: ws\r\n')],
    serve: (server, told) => {
      server.on('request', (req: Any, res: Any) => { told.push(`request ${String(req.url)}`); res.end('x') })
      server.on('upgrade', (req: Any, socket: Any) => { told.push(`upgrade ${String(req.url)}`); setTimeout(() => socket.end(), 50) })
    }
  }
]

async function play (one: Case, create: (options: Options) => Any): Promise<unknown> {
  const server = create({ ...one.options })
  const told: unknown[] = []
  one.serve(server, told)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { data, closed } = await rawExchange((server.address() as AddressInfo).port, one.script, { timeoutMs: one.timeoutMs ?? 700 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  server.closeAllConnections()
  server.close()
  return { data: data.replace(/Date: [^\r]*/g, 'Date: -'), closed, told }
}

describe('http.Server beside Node\'s', () => {
  it.each(cases.map((one) => [one.name, one] as const))('%s', async (_name, one) => {
    const node = await play(one, (options) => nodeHttp.createServer(options))
    expect(await play(one, (options) => createServer({ ...options, [kListen]: listenViaRealSocket() }))).toEqual(node)
  })

  it('destroys a request made with no socket', () => {
    const message = new IncomingMessage()
    expect(message.destroy()).toBe(message)
  })

  it('checks the options as Node does', () => {
    for (const options of ['x', { requestTimeout: 10, headersTimeout: 20 }, { requestTimeout: 'a' }, { keepAliveTimeout: -1 }, { shouldUpgradeCallback: 1 }]) {
      expect(code(() => createServer(options as never)), JSON.stringify(options)).toBe(code(() => nodeHttp.createServer(options as never)))
    }
    const [ours, theirs] = [createServer({ requestTimeout: 20000 }), nodeHttp.createServer({ requestTimeout: 20000 }) as Any]
    expect([ours.headersTimeout, ours.keepAliveTimeoutBuffer]).toEqual([theirs.headersTimeout, theirs.keepAliveTimeoutBuffer])
  })
})
