// The messages `http` reads and refuses, beside Node 24.11.1's own: the same bytes go to a Node server and to this
// package's, and to a Node request and to this package's, over an in-memory socket pair, and everything each one
// reports is compared: heads, bodies, trailers, errors and the bytes answered.

import { createRequire } from 'node:module'
import { duplexPair, type Duplex } from 'node:stream'
import { describe, expect, it } from 'vitest'
import shimHttp from '../http.js'

const nodeHttp = createRequire(import.meta.url)('node:http') as typeof shimHttp

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)) }

/** A socket pair whose far end has the timer methods a request calls on its socket. */
function pair (): [Duplex, Duplex] {
  const [near, far] = duplexPair()
  Object.assign(near, { setTimeout: () => near, setNoDelay: () => near, setKeepAlive: () => near })
  near.on('error', () => {})
  far.on('error', () => {})
  return [near, far]
}

interface Served { readonly events: unknown[], readonly reply: string }

/** What a server, and the peer of its connection, see of the bytes written to it. */
async function serve (http: any, writes: readonly string[], options: object = {}, listensForErrors = true, endsAfter = false): Promise<Served> {
  const [client, socket] = pair()
  const events: unknown[] = []
  const server = http.createServer(options)
  server.on('request', (req: any, res: any) => {
    events.push(['request', req.method, req.url, req.httpVersion, { ...req.headers }, req.rawHeaders, { ...req.headersDistinct }])
    const body: Buffer[] = []
    req.on('error', (error: any) => events.push(['request error', error.code]))
    req.on('data', (chunk: Buffer) => body.push(chunk))
    req.on('end', () => {
      events.push(['end', Buffer.concat(body).toString('latin1'), { ...req.trailers }, req.rawTrailers, { ...req.trailersDistinct }])
      res.sendDate = false
      res.end('ok')
    })
  })
  if (listensForErrors) {
    server.on('clientError', (error: any, at: Duplex) => {
      events.push(['clientError', error.code, error.message])
      at.destroy()
    })
  }
  let reply = ''
  client.on('data', (chunk: Buffer) => { reply += chunk.toString('latin1') })
  server.emit('connection', socket)
  for (const bytes of writes) {
    client.write(Buffer.from(bytes, 'latin1'))
    await settle()
  }
  if (endsAfter) {
    client.end()
    await settle()
  }
  client.destroy()
  socket.destroy()
  await settle()
  // A request's end comes a tick later on one than on the other, so requests and their ends may interleave differently:
  // each kind is compared in its own order.
  const kind = (event: unknown): string => String((event as unknown[])[0])
  events.sort((a, b) => kind(a).localeCompare(kind(b)))
  // The two servers answer at different moments: that a response is dated is compared, not the second it names.
  return { events, reply: reply.replace(/\r\n(Keep-Alive): [^\r]*/g, '').replace(/\r\nDate: [^\r]*/g, '\r\nDate: (now)') }
}

/** What a request sees of the bytes its server answers. */
async function fetch (http: any, writes: readonly string[], options: { method?: string, [option: string]: unknown } = {}, endsAfter = true): Promise<unknown[]> {
  const [near, far] = pair()
  const events: unknown[] = []
  far.on('data', () => {})
  const request = http.request({ host: '127.0.0.1', port: 9, path: '/', createConnection: () => near, ...options })
  const head = (res: any): unknown[] => [res.statusCode, res.statusMessage, res.httpVersion, { ...res.headers }, res.rawHeaders, { ...res.headersDistinct }]
  request.on('information', (info: any) => events.push(['information', info.statusCode, { ...info.headers }]))
  request.on('continue', () => events.push(['continue']))
  request.on('response', (res: any) => {
    events.push(['response', ...head(res)])
    const body: Buffer[] = []
    res.on('data', (chunk: Buffer) => body.push(chunk))
    res.on('error', (error: any) => events.push(['response error', error.code]))
    // Trailers are left out: this client reports none (client-limits.test.ts).
    res.on('end', () => events.push(['end', Buffer.concat(body).toString('latin1')]))
  })
  for (const name of ['upgrade', 'connect']) {
    request.on(name, (res: any, _socket: unknown, rest: Buffer) => events.push([name, ...head(res), rest.toString('latin1')]))
  }
  request.on('error', (error: any) => events.push(['error', error.code, error.message.startsWith('Parse Error') ? error.message : '']))
  request.end()
  await settle()
  for (const bytes of writes) {
    far.write(Buffer.from(bytes, 'latin1'))
    await settle()
  }
  if (endsAfter) far.end()
  await settle()
  request.destroy()
  await settle()
  // A failed message is told on the request and on its response, in another order here.
  return events.sort((a, b) => Number(String((a as unknown[])[0]).endsWith('error')) - Number(String((b as unknown[])[0]).endsWith('error')) || String((a as unknown[])[0]).localeCompare(String((b as unknown[])[0])))
}

const POST = 'POST /p HTTP/1.1\r\nHost: a\r\n'
const GET = 'GET /g HTTP/1.1\r\nHost: a\r\n\r\n'
const TE = 'Transfer-Encoding: chunked\r\n'
const chunked = (body: string): string[] => [`${POST}${TE}\r\n${body}`]
const head = (lines: string): string[] => [`GET / HTTP/1.1\r\nHost: a\r\n${lines}\r\n`]
const twice = (name: string): string => `${name}: 1\r\n${name}: 2\r\n`
const REPEATED = ['Content-Type', 'Server', 'ETag', 'Age', 'User-Agent', 'Authorization', 'From', 'Location', 'Referer', 'Retry-After', 'Expires',
  'Last-Modified', 'Max-Forwards', 'If-Modified-Since', 'If-Unmodified-Since', 'Proxy-Authorization', 'Accept', 'Cookie', 'Set-Cookie', 'X-A',
  'Via', 'Cache-Control'].map(twice).join('')

const REQUESTS: Record<string, string[]> = {
  'two requests in one write': [GET + GET],
  'byte by byte': [...`${POST}Content-Length: 3\r\n\r\nabc`],
  'blank lines before and between': [`\r\n\r\n${GET}\r\n\r\n${GET}`],
  'a chunked body with extensions and trailers': [...chunked('3;a=b\r\nabc\r\n0;z\r\nT: 1\r\nT: 2\r\n\r\n'), GET],
  'forty headers, past one batch': head(Array.from({ length: 40 }, (_, i) => `X-${String(i)}: ${String(i)}\r\n`).join('')),
  'no CRLF after chunk data': [`${POST}${TE}\r\n3\r\nabcXY0\r\n\r\n${GET}`],
  'more chunk data than its size': chunked('3\r\nabcd\r\n0\r\n\r\n'),
  'a bare LF in a chunk extension': chunked('5;x\nab\r\nhello\r\n0\r\n\r\n'),
  'a bare LF after an extension': chunked('3;a\nabc\r\n0\r\n\r\n'),
  'a bare CR in a chunk extension': chunked('3;a\rb\r\nabc\r\n0\r\n\r\n'),
  'a bare LF after the chunk size': chunked('3\nabc\r\n0\r\n\r\n'),
  'a bare LF after the chunk data': chunked('3\r\nabc\n0\r\n\r\n'),
  'a space after the chunk size': chunked('3 \r\nabc\r\n0\r\n\r\n'),
  'a chunk size with 0x': chunked('0x3\r\nabc\r\n0\r\n\r\n'),
  'a negative chunk size': chunked('-3\r\nabc\r\n0\r\n\r\n'),
  'a signed chunk size': chunked('+3\r\nabc\r\n0\r\n\r\n'),
  'no chunk size': chunked('\r\nabc\r\n0\r\n\r\n'),
  'a chunk size past 2^64': chunked('10000000000000003\r\nabc\r\n0\r\n\r\n'),
  'chunk extensions past their limit': chunked(`3;${'a'.repeat(17000)}\r\nabc\r\n0\r\n\r\n`),
  'Content-Length in the trailers': chunked('0\r\nContent-Length: 9\r\n\r\n'),
  'a space in a trailer name': chunked('0\r\nX Y: b\r\n\r\n'),
  'a folded trailer': chunked('0\r\nA: b\r\n c\r\n\r\n'),
  'a trailer section past the header size': chunked(`0\r\n${'X: 0123456789012345678901234567890\r\n'.repeat(600)}\r\n`),
  'two equal Content-Length': [`${POST}Content-Length: 3\r\nContent-Length: 3\r\n\r\nabc${GET}`],
  'two different Content-Length': [`${POST}Content-Length: 3\r\nContent-Length: 30\r\n\r\nabc${GET}`],
  'Content-Length then Transfer-Encoding': [`${POST}Content-Length: 3\r\n${TE}\r\n0\r\n\r\n${GET}`],
  'Transfer-Encoding then Content-Length': [`${POST}${TE}Content-Length: 3\r\n\r\n0\r\n\r\n${GET}`],
  'chunked then identity': [`${POST}${TE}Transfer-Encoding: identity\r\n\r\n0\r\n\r\n${GET}`],
  'chunked twice': [`${POST}Transfer-Encoding: chunked, chunked\r\n\r\n0\r\n\r\n`],
  'chunked twice, in two lines': [`${POST}${TE}${TE}\r\n0\r\n\r\n`],
  'identity alone': [`${POST}Transfer-Encoding: identity\r\n\r\nabc${GET}`],
  'chunked then gzip': [`${POST}Transfer-Encoding: chunked, gzip\r\n\r\n0\r\n\r\n${GET}`],
  'gzip then chunked': [`${POST}Transfer-Encoding: gzip, chunked\r\n\r\n0\r\n\r\n${GET}`],
  xchunked: [`${POST}Transfer-Encoding: xchunked\r\n\r\n0\r\n\r\n`],
  'a quoted chunked': [`${POST}Transfer-Encoding: "chunked"\r\n\r\n0\r\n\r\n`],
  'a vertical tab before chunked': [`${POST}Transfer-Encoding: \x0bchunked\r\n\r\n0\r\n\r\n`],
  'chunked on HTTP/1.0': [`POST /p HTTP/1.0\r\nHost: a\r\nConnection: keep-alive\r\n${TE}\r\n0\r\n\r\n`],
  'a signed Content-Length': [`${POST}Content-Length: +3\r\n\r\nabc`],
  'a listed Content-Length': [`${POST}Content-Length: 3, 3\r\n\r\nabc`],
  'a hexadecimal Content-Length': [`${POST}Content-Length: 0x3\r\n\r\nabc`],
  'an empty Content-Length': [`${POST}Content-Length: \r\n\r\nabc`],
  'a Content-Length past 2^64': [`${POST}Content-Length: 18446744073709551617\r\n\r\nabc`],
  'two numbers in Content-Length': [`${POST}Content-Length: 3 4\r\n\r\nabc`],
  'a space before the Content-Length colon': [`${POST}Content-Length : 3\r\n\r\nabc`],
  'a space after Content-Length': [`${POST}Content-Length: 3 \r\n\r\nabc${GET}`],
  'bare LF only': ['GET / HTTP/1.1\nHost: a\n\n'],
  'a bare LF between headers': head('X: a\nY: b\r\n'),
  'a bare LF ending the head': [`GET / HTTP/1.1\r\nHost: a\r\n\n${GET}`],
  'a bare CR in a value': head('X: a\rb\r\n'),
  'a folded header': head('X: b\r\n c\r\n'),
  'a header folded with a tab': head('X: b\r\n\tc\r\n'),
  'a NUL in a value': head('X: b\0\r\n'),
  'a space before the first header': ['GET / HTTP/1.1\r\n Host: a\r\n\r\n'],
  'an empty header name': head(': x\r\n'),
  'a header without a colon': head('foo\r\n'),
  'a byte past ASCII in a name': head('X\xe9: 1\r\n'),
  'bytes past ASCII in a value': head('X: \xe9\xa0\r\n'),
  'a lower-case method': ['get / HTTP/1.1\r\n\r\n'],
  'an unknown method': ['BREW / HTTP/1.1\r\n\r\n'],
  'an RTSP method': ['DESCRIBE / HTTP/1.1\r\n\r\n'],
  'two spaces after the method': ['GET  / HTTP/1.1\r\nHost: a\r\n\r\n'],
  'a space in the URL': ['GET /a b HTTP/1.1\r\n\r\n'],
  'a control byte in the URL': ['GET /\x01 HTTP/1.1\r\nHost: a\r\n\r\n'],
  'a byte past ASCII in the URL': ['GET /\xe9 HTTP/1.1\r\nHost: a\r\n\r\n'],
  'a URL with no slash': ['GET foo HTTP/1.1\r\nHost: a\r\n\r\n'],
  'an absolute URL': ['GET http://x/y HTTP/1.1\r\nHost: a\r\n\r\n'],
  'an asterisk': ['OPTIONS * HTTP/1.1\r\nHost: a\r\n\r\n'],
  'version 1.2': ['GET / HTTP/1.2\r\nHost: a\r\n\r\n'],
  'version 2.0': ['GET / HTTP/2.0\r\nHost: a\r\n\r\n'],
  'no version': ['GET /\r\n\r\n'],
  'a head past the header size': head(`X: ${'a'.repeat(17000)}\r\n`),
  'a URL past the header size': [`GET /${'a'.repeat(17000)} HTTP/1.1\r\n\r\n`],
  'a head just under the header size': head(`X: ${'a'.repeat(16360)}\r\n`),
  'no Host': ['GET / HTTP/1.1\r\n\r\n'],
  'a body on GET': [`GET / HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\n\r\nabc${GET}`],
  'an upgrade nobody listens for': [`GET / HTTP/1.1\r\nHost: a\r\nConnection: upgrade\r\nUpgrade: ws\r\n\r\n`, GET],
  'Connection: close': ['GET / HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n'],
  'HTTP/1.0': ['GET / HTTP/1.0\r\n\r\n'],
  'repeated headers': head(REPEATED),
  'two Host headers': head('Host: b\r\n'),
  // The inputs of Node's own test-http-missing-header-separator-{cr,lf}, -transfer-encoding-smuggling,
  // -transfer-encoding-repeated-chunked and -blank-header.
  'a header split by a bare LF, hiding a length': head('Dummy: x\nContent-Length: 23\r\n'),
  'a name split by a bare LF': chunked('1\r\nA\r\n0\r\n\r\n').map((text) => text.replace(TE, 'x:x\nTransfer-Encoding: chunked\r\n')),
  'an empty value ended by a bare LF': [`${POST}x:\nTransfer-Encoding: chunked\r\n\r\n1\r\nA\r\n0\r\n\r\n`],
  'a header split by a bare CR, hiding a length': head('Dummy: x\rContent-Length: 23\r\n'),
  'a name split by a bare CR': [`${POST}x:x\rTransfer-Encoding: chunked\r\n\r\n1\r\nA\r\n0\r\n\r\n`],
  'an empty value ended by a bare CR': [`${POST}x:\rTransfer-Encoding: chunked\r\n\r\n1\r\nA\r\n0\r\n\r\n`],
  'a second coding that only looks chunked': [`${POST}${TE}Transfer-Encoding: chunked-false\r\nConnection: upgrade\r\n\r\n1\r\nA\r\n0\r\n\r\n${GET}`],
  'a folded coding': [`${POST}${TE} , chunked-false\r\nConnection: upgrade\r\n\r\n1\r\nA\r\n0\r\n\r\n${GET}`],
  chunkedchunked: [`${POST}Transfer-Encoding: chunkedchunked\r\n\r\n1\r\nA\r\n0\r\n`],
  'a blank header': ['GET /blah HTTP/1.1\r\nHost: a\r\nCookie:\r\n\r\n']
}

const OK = 'HTTP/1.1 200 OK\r\n'
const answer = (lines: string, body = ''): string[] => [`${OK}${lines}\r\n${body}`]

const RESPONSES: Record<string, string[]> = {
  'a length body': answer('Content-Length: 3\r\n', 'abc'),
  'a body to the end of the connection': answer('X: 1\r\n', 'abc'),
  'a chunked body with trailers to skip': answer(TE, '3\r\nabc\r\n0\r\nT: 1\r\nContent-Type: t\r\nContent-Type: u\r\n\r\n'),
  'a body cut off': answer('Content-Length: 9\r\n', 'abc'),
  'a head cut off': [`${OK}Content-`],
  'nothing': [],
  'a 100 and a 103 before the answer': [`HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 103 Early Hints\r\nLink: a\r\n\r\n${OK}Content-Length: 0\r\n\r\n`],
  'a 204': ['HTTP/1.1 204 No Content\r\n\r\n'],
  'a 304 with a length': ['HTTP/1.1 304 Not Modified\r\nContent-Length: 9\r\n\r\n'],
  'no reason phrase': ['HTTP/1.1 200\r\nContent-Length: 0\r\n\r\n'],
  'a 101 upgrade': ['HTTP/1.1 101 Switching Protocols\r\nUpgrade: ws\r\nConnection: upgrade\r\n\r\nrest'],
  'a 101 with no Connection header': ['HTTP/1.1 101 Switching Protocols\r\nUpgrade: ws\r\n\r\nrest'],
  'a status line that is not one': ['ICE 200 OK\r\n\r\n'],
  'version 1.2': ['HTTP/1.2 200 OK\r\n\r\n'],
  'a two-digit status': ['HTTP/1.1 20 OK\r\n\r\n'],
  'two Content-Length': answer('Content-Length: 3\r\nContent-Length: 4\r\n', 'abcd'),
  'two equal Content-Length': answer('Content-Length: 3\r\nContent-Length: 3\r\n', 'abc'),
  'Content-Length and Transfer-Encoding': answer(`${TE}Content-Length: 3\r\n`, '3\r\nabc\r\n0\r\n\r\n'),
  'Transfer-Encoding after Content-Length': answer(`Content-Length: 3\r\n${TE}`, '3\r\nabc\r\n0\r\n\r\n'),
  'chunked then gzip': answer('Transfer-Encoding: chunked, gzip\r\n', 'abc'),
  'a signed Content-Length': answer('Content-Length: +3\r\n', 'abc'),
  'a Content-Length past 2^64': answer('Content-Length: 18446744073709551617\r\n', 'abc'),
  'no CRLF after chunk data': answer(TE, '3\r\nabcXY0\r\n\r\n'),
  'a bare LF after the chunk size': answer(TE, '3\nabc\r\n0\r\n\r\n'),
  'a space after the chunk size': answer(TE, '3 \r\nabc\r\n0\r\n\r\n'),
  'a chunk size past 2^64': answer(TE, '10000000000000003\r\nabc\r\n0\r\n\r\n'),
  'bare LF only': ['HTTP/1.1 200 OK\nContent-Length: 0\n\n'],
  'a bare CR in a value': answer('X: a\rb\r\n'),
  'a folded header': answer('X: b\r\n c\r\n'),
  'a space before the colon': answer('Content-Length : 0\r\n'),
  'a head past the header size': answer(`X: ${'a'.repeat(17000)}\r\n`),
  'repeated headers': answer(`${REPEATED}Content-Length: 0\r\n`),
  // Node's test-http-client-reject-cr-no-lf.
  'a CR with no LF after a value': answer('Foo: Bar\rContent-Length: 1\r\n')
}

describe('a server reads each message as Node\'s does', () => {
  it.each(Object.entries(REQUESTS))('%s', async (_name, writes) => {
    expect(await serve(shimHttp, writes)).toEqual(await serve(nodeHttp, writes))
  })

  it.each(Object.entries(REQUESTS))('%s, with no clientError listener', async (_name, writes) => {
    expect((await serve(shimHttp, writes, {}, false)).reply).toEqual((await serve(nodeHttp, writes, {}, false)).reply)
  })

  it('a request cut off by the end of the connection', async () => {
    const writes = [`${POST}Content-Length: 9\r\n\r\nabc`]
    expect(await serve(shimHttp, writes, {}, true, true)).toEqual(await serve(nodeHttp, writes, {}, true, true))
  })

  it('repeated headers and trailers with joinDuplicateHeaders', async () => {
    const writes = [...head(REPEATED), `${POST}${TE}\r\n0\r\n${twice('Content-Type')}\r\n`]
    const options = { joinDuplicateHeaders: true }
    expect(await serve(shimHttp, writes, options)).toEqual(await serve(nodeHttp, writes, options))
  })
})

describe('a request reads each response as Node\'s does', () => {
  it.each(Object.entries(RESPONSES))('%s', async (_name, writes) => {
    expect(await fetch(shimHttp, writes)).toEqual(await fetch(nodeHttp, writes))
  })

  it.each([
    ['a HEAD answer with a length', 'HEAD', answer('Content-Length: 9\r\n')],
    ['a CONNECT answer', 'CONNECT', ['HTTP/1.1 200 OK\r\n\r\ntunnel']]
  ])('%s', async (_name, method, writes) => {
    expect(await fetch(shimHttp, writes, { method })).toEqual(await fetch(nodeHttp, writes, { method }))
  })

  it('repeated headers with joinDuplicateHeaders, and a larger maxHeaderSize', async () => {
    for (const [writes, options] of [[RESPONSES['repeated headers']!, { joinDuplicateHeaders: true }], [RESPONSES['a head past the header size']!, { maxHeaderSize: 32768 }]] as const) {
      expect(await fetch(shimHttp, writes, options)).toEqual(await fetch(nodeHttp, writes, options))
    }
  })
})
