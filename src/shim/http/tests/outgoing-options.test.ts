// The two options Node's OutgoingMessage keeps under symbols, `highWaterMark` and `uniqueHeaders`, and the cookie header
// Node joins whatever the options say. Each is run on the shim's classes and on Node 24.11.1's own `node:http`, with the
// same calls, and the heads and answers are held equal: a head built without a socket on the message classes, a head
// a server sends for a handler that sets array headers, and the symbols the legacy modules name.

import http, { OutgoingMessage as NodeOutgoingMessage } from 'node:http'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import { OutgoingMessage } from '../outgoing-message.js'
import { ServerResponse } from '../server-response.js'
import { IncomingMessage } from '../message.js'
import { Server } from '../server.js'
import { kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption } from '../outgoing-options.js'
import { kIncomingMessage, kServerResponse } from '../server-symbols.js'
import { rawExchange, splitReply, startServer, stopServers } from '../../tests/support/http-server-harness.js'

const nodeRequire = createRequire(import.meta.url)
const nodeOutgoing = nodeRequire('node:_http_outgoing') as { kHighWaterMark: symbol, kUniqueHeaders: symbol, parseUniqueHeadersOption: (headers: unknown) => Set<string> | null }

afterEach(async () => { await stopServers() })

/** The head a message with no socket builds for the headers, as text. Node's `_storeHeader` reads its headers from the argument its callers pass. */
function head (Message: typeof OutgoingMessage | typeof NodeOutgoingMessage, headers: Array<[string, string | string[]]>, unique?: string[]): string {
  const message = new Message() as unknown as Record<string | symbol, unknown> & { setHeader: (name: string, value: string | string[]) => void, _storeHeader: (line: string, headers?: unknown) => void, _header: string }
  const own = Message === OutgoingMessage
  if (unique !== undefined) message[own ? kUniqueHeaders : nodeOutgoing.kUniqueHeaders] = own ? parseUniqueHeadersOption(unique) : nodeOutgoing.parseUniqueHeadersOption(unique)
  for (const [name, value] of headers) message.setHeader(name, value)
  const outHeaders = Object.getOwnPropertySymbols(message).find((symbol) => symbol.description === 'kOutHeaders')
  message._storeHeader('HTTP/1.1 200 OK\r\n', own || outHeaders === undefined ? undefined : message[outHeaders])
  return message._header
}

describe('highWaterMark', () => {
  it('is 65536 for a message with no socket and no option, as Node answers on Linux', () => {
    // Node's stream default is the host's: 16 KiB on Windows, 64 KiB elsewhere. The guest is a Linux machine on every host.
    expect(new NodeOutgoingMessage().writableHighWaterMark).toBe(process.platform === 'win32' ? 16384 : 65536)
    expect(new OutgoingMessage().writableHighWaterMark).toBe(65536)
  })

  it('is the option a message was made with, for a message with no socket, as Node answers', () => {
    for (const highWaterMark of [1, 5, 1024, 2 ** 20]) {
      expect(new OutgoingMessage({ highWaterMark }).writableHighWaterMark).toBe(new (NodeOutgoingMessage as unknown as new (options: { highWaterMark: number }) => NodeOutgoingMessage)({ highWaterMark }).writableHighWaterMark)
      expect(new OutgoingMessage({ highWaterMark }).writableHighWaterMark).toBe(highWaterMark)
    }
  })

  it('reaches a ServerResponse made with the option, which holds it under the symbol Node holds it under', () => {
    const response = new (ServerResponse as unknown as new (request: IncomingMessage, options: { highWaterMark: number }) => ServerResponse)(new IncomingMessage(null as never), { highWaterMark: 7 })
    expect(response.writableHighWaterMark).toBe(7)
    expect((response as unknown as Record<symbol, unknown>)[kHighWaterMark]).toBe(7)
    expect((kHighWaterMark as symbol).description).toBe(nodeOutgoing.kHighWaterMark.description)
  })
})

describe('parseUniqueHeadersOption', () => {
  it('lower-cases the names into a set, and answers null for what is no array, as Node does', () => {
    for (const value of [['A', 'b', 'A'], [], ['Set-Cookie'], undefined, null, 'x', 5, {}]) {
      const listed = (set: Set<string> | null): string[] | null => set === null ? null : [...set]
      expect([value, listed(parseUniqueHeadersOption(value))]).toEqual([value, listed(nodeOutgoing.parseUniqueHeadersOption(value))])
    }
  })

  it('throws for a name that is no string, as Node does', () => {
    const thrown = (fn: () => unknown): unknown => { try { fn() } catch (error) { return `${(error as Error).name}: ${(error as Error).message}` } return undefined }
    for (const value of [[5], [null], [{}], ['a', undefined]]) {
      expect([value, thrown(() => parseUniqueHeadersOption(value))]).toEqual([value, thrown(() => nodeOutgoing.parseUniqueHeadersOption(value))])
    }
  })
})

describe('the head of a message', () => {
  const sets: Array<[string, Array<[string, string | string[]]>, string[] | undefined]> = [
    ['an array header with no option: one line a value', [['X-A', ['1', '2']], ['X-B', 'c']], undefined],
    ['an array header named by the option: one line, joined by a semicolon', [['X-A', ['1', '2']], ['X-B', ['3', '4']]], ['x-a']],
    ['a name in another case than the option\'s', [['X-A', ['1', '2']]], ['X-a']],
    ['a one-value array named by the option', [['X-A', ['1']]], ['x-a']],
    ['a string value named by the option', [['X-A', 'one']], ['x-a']],
    ['set-cookie named by the option', [['Set-Cookie', ['a=1', 'b=2']]], ['set-cookie']],
    ['set-cookie with no option', [['Set-Cookie', ['a=1', 'b=2']]], undefined],
    ['a cookie of two values: joined with no option', [['Cookie', ['a=1', 'b=2']]], undefined],
    ['a cookie of two values: joined whatever the case of its name', [['COOKIE', ['a=1', 'b=2']]], undefined],
    ['a cookie of one value', [['Cookie', ['a=1']]], undefined],
    ['a cookie of three values named by the option', [['Cookie', ['a=1', 'b=2', 'c=3']]], ['cookie']]
  ]

  it.each(sets)('%s', (_name, headers, unique) => {
    expect(head(OutgoingMessage, headers, unique)).toBe(head(NodeOutgoingMessage, headers, unique))
  })

  it('joins by a semicolon where Node joins, and writes a line a value where Node does', () => {
    expect(head(OutgoingMessage, [['X-A', ['1', '2']]], ['x-a'])).toContain('X-A: 1; 2\r\n')
    expect(head(OutgoingMessage, [['X-A', ['1', '2']]])).toContain('X-A: 1\r\nX-A: 2\r\n')
    expect(head(OutgoingMessage, [['Cookie', ['a=1', 'b=2']]])).toContain('Cookie: a=1; b=2\r\n')
  })
})

/** The head a server with `options` sends for a handler that sets headers: its text with the date removed. */
async function serverHead (options: object, nodeSide: boolean): Promise<string> {
  const handler = (_request: unknown, response: { setHeader: (name: string, value: string[]) => void, end: (body: string) => void }): void => {
    response.setHeader('X-A', ['1', '2'])
    response.setHeader('X-B', ['3', '4'])
    response.setHeader('Set-Cookie', ['a=1', 'b=2'])
    response.setHeader('Cookie', ['c=1', 'd=2'])
    response.end('x')
  }
  const script = 'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'
  if (!nodeSide) {
    const { port } = await startServer(handler as never, options as never)
    return splitReply((await rawExchange(port, script, { until: '\r\n\r\nx' })).data).head.replace(/Date: [^\r]*\r\n/, '')
  }
  const server = http.createServer(options, handler as never)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return splitReply((await rawExchange((server.address() as { port: number }).port, script, { until: '\r\n\r\nx' })).data).head.replace(/Date: [^\r]*\r\n/, '')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('a server\'s uniqueHeaders option', () => {
  it('sends the listed array headers as one line each, joined by a semicolon, as Node\'s server does', async () => {
    for (const options of [{ uniqueHeaders: ['x-a', 'Set-Cookie'] }, { uniqueHeaders: [] }, {}, { uniqueHeaders: 'x-a' }]) {
      expect([options, await serverHead(options, false)]).toEqual([options, await serverHead(options, true)])
    }
    const own = await serverHead({ uniqueHeaders: ['x-a', 'Set-Cookie'] }, false)
    expect(own).toContain('X-A: 1; 2')
    expect(own).toContain('Set-Cookie: a=1; b=2')
    expect(own).toContain('X-B: 3\r\nX-B: 4')
    expect(own).toContain('Cookie: c=1; d=2')
  })

  it('joins a listed trailer\'s array too, and sends the others one line each, as Node\'s server does', async () => {
    const trailers = async (nodeSide: boolean): Promise<string> => {
      const options = { uniqueHeaders: ['x-a'] }
      const handler = (_request: unknown, response: { setHeader: (name: string, value: string) => void, write: (body: string) => void, addTrailers: (headers: object) => void, end: () => void }): void => {
        response.setHeader('Trailer', 'X-A, X-B')
        response.write('b')
        response.addTrailers({ 'X-A': ['1', '2'], 'X-B': ['3', '4'] })
        response.end()
      }
      const script = 'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'
      const after = (data: string): string => data.slice(data.indexOf('\r\n\r\n') + 4)
      const until = '\r\nx-b: 4\r\n\r\n'
      if (!nodeSide) {
        const { port } = await startServer(handler as never, options as never)
        return after((await rawExchange(port, script, { until })).data.replaceAll('X-B', 'x-b'))
      }
      const server = http.createServer(options, handler as never)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      try {
        return after((await rawExchange((server.address() as { port: number }).port, script, { until })).data.replaceAll('X-B', 'x-b'))
      } finally {
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
    const own = await trailers(false)
    expect(own).toBe(await trailers(true))
    expect(own).toContain('X-A: 1; 2\r\n')
  })

  it('refuses a name that is no string when the server is made, as Node does', () => {
    expect(() => new Server({ uniqueHeaders: [5] as never })).toThrow(TypeError)
    expect(() => http.createServer({ uniqueHeaders: [5] as never })).toThrow(TypeError)
  })
})

describe('the symbols Node keeps a server\'s classes under', () => {
  it('read and write the classes the server builds a request and a response from', () => {
    const server = new Server()
    expect(server[kServerResponse]).toBe(ServerResponse)
    expect(server[kIncomingMessage]).toBe(IncomingMessage)
    class Own extends ServerResponse {}
    class OwnRequest extends IncomingMessage {}
    server[kServerResponse] = Own
    server[kIncomingMessage] = OwnRequest
    expect(server.requestClasses).toEqual({ ServerResponse: Own, IncomingMessage: OwnRequest })
  })

  it('are named as Node names them', () => {
    const nodeServerModule = nodeRequire('node:_http_server') as { kServerResponse: symbol }
    const nodeCommon = nodeRequire('node:_http_common') as { kIncomingMessage: symbol }
    expect([kServerResponse.description, kIncomingMessage.description]).toEqual([nodeServerModule.kServerResponse.description, nodeCommon.kIncomingMessage.description])
  })
})
