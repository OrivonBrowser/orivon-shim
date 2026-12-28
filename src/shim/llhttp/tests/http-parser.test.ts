// `HTTPParser` beside Node 24.11.1's own binding: the same input, split the same way, gives the same callbacks with the
// same arguments, the same answers from execute() and finish(), and the same errors.

import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import { HTTPParser } from '../http-parser.js'
import { forgetLlhttpEngine, loadLlhttpEngine, refuseSynchronousStart } from '../engine.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

const NodeParser = (createRequire(import.meta.url)('node:_http_common') as { HTTPParser: typeof HTTPParser }).HTTPParser

interface Run { lenient?: number, maxHeaderSize?: number, onHeadersComplete?: () => unknown, throwIn?: 'headersComplete' | 'body' | 'complete', pauseIn?: 'headersComplete' | 'body' }

/** Everything a caller can see of parsing `chunks`, then of finish(). */
function trace (Parser: typeof HTTPParser, type: 'REQUEST' | 'RESPONSE', chunks: readonly string[], options: Run = {}): unknown[] {
  const log: unknown[] = []
  const parser = new Parser()
  parser.initialize(Parser[type], {}, options.maxHeaderSize ?? 0, options.lenient ?? 0)
  const hook = (at: 'headersComplete' | 'body' | 'complete'): void => {
    if (options.throwIn === at) throw new Error(`thrown in ${at}`)
    if (options.pauseIn === at) parser.pause()
  }
  parser[Parser.kOnMessageBegin] = function (this: unknown) { log.push(['begin', this === parser]) }
  parser[Parser.kOnHeaders] = function (headers: string[], url: string) { log.push(['headers', headers, url]) }
  parser[Parser.kOnHeadersComplete] = function (...args: unknown[]) { log.push(['complete-headers', args]); upgraded ||= args[7] === true; hook('headersComplete'); return options.onHeadersComplete?.() }
  parser[Parser.kOnBody] = function (chunk: Uint8Array) { log.push(['body', Array.from(chunk).join(',')]); hook('body') }
  parser[Parser.kOnMessageComplete] = function () { log.push(['message-complete']); hook('complete') }
  // Once a parser has stopped, the positions it answers point into an input it no longer holds: Node's are whatever
  // the addresses make, so they are not compared.
  let stopped = false
  // After an upgrade a parser stops too, though no error says so.
  let upgraded = false
  const show = (step: () => unknown, finishing = false): void => {
    try {
      const result = step()
      if (result instanceof Error) {
        const { message, code, reason, bytesParsed } = result as Error & Record<string, unknown>
        log.push(['error', message, code, reason, stopped || finishing ? 'unread' : Math.max(bytesParsed as number, 0)])
        stopped = true
      // After an upgrade, too, Node answers the distance to an earlier input: a negative number, read as 0.
      } else log.push(['result', typeof result !== 'number' ? result : stopped ? 'unread' : Math.max(result, 0)])
    } catch (error) {
      log.push(['thrown', (error as Error).message])
    }
    stopped ||= upgraded
  }
  for (const chunk of chunks) show(() => parser.execute(Buffer.from(chunk, 'latin1')))
  if (options.pauseIn !== undefined) parser.resume()
  show(() => parser.finish(), true)
  return log
}

function same (type: 'REQUEST' | 'RESPONSE', chunks: readonly string[], options: Run = {}): void {
  expect(trace(HTTPParser, type, chunks, options), JSON.stringify({ chunks, options })).toEqual(trace(NodeParser, type, chunks, options))
}

/** The whole input, byte by byte, and cut in three places. */
function splits (input: string): string[][] {
  const cuts = [Math.floor(input.length / 4), Math.floor(input.length / 2), input.length - 3]
  return [[input], [...input], [input.slice(0, cuts[0]), input.slice(cuts[0], cuts[1]), input.slice(cuts[1], cuts[2]), input.slice(cuts[2])]]
}

const many = Array.from({ length: 80 }, (_, i) => `X-${String(i)}: v${String(i)}\r\n`).join('')

const REQUESTS = [
  'GET /a?b=1 HTTP/1.1\r\nHost: x\r\nX-Trail:  padded \t \r\n\r\n',
  `POST /p HTTP/1.1\r\n${many}Content-Length: 3\r\n\r\nabc`,
  'POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3;ext=1;q="a b"\r\nabc\r\n2\r\nde\r\n0\r\nTrailer: t \r\nOther: u\r\n\r\n',
  'GET /ws HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nrest',
  'CONNECT h:443 HTTP/1.1\r\n\r\ntunnel',
  'GET / HTTP/1.0\r\nConnection: keep-alive\r\n\r\nGET /2 HTTP/1.1\r\nConnection: close\r\n\r\nx',
  '\r\n\r\nM-SEARCH * HTTP/1.1\r\n\r\n',
  'PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n',
  'GET / HTTP/1.1\r\nContent-Length: 10\r\n\r\nshort',
  'GET / HTTP/1.1\r\nHost: x\r\n',
  'BREW /pot HTTP/1.1\r\n\r\n',
  'GET / HTTP/1.1\r\nBad Header: x\r\n\r\n',
  'GET / HTTP/1.1\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n',
  'GET / HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 1\r\n\r\na',
  'GET / HTTP/1.1\nHost: x\n\n',
  'GET / HTTP/3.7\r\n\r\n',
  'GET /é HTTP/1.1\r\nX: café\r\n\r\n',
  'POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n'
]

const RESPONSES = [
  'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi',
  'HTTP/1.1 404 Not Found\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nno\r\n0\r\nT: 1\r\n\r\n',
  'HTTP/1.1 200 OK\r\n\r\nuntil close',
  'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n',
  'HTTP/1.1 101 Switching Protocols\r\nUpgrade: h2c\r\nConnection: upgrade\r\n\r\nraw',
  'HTTP/1.1 200\r\nSet-Cookie: a\r\nSet-Cookie: b\r\n\r\n',
  'HTP/1.1 200 OK\r\n\r\n',
  'HTTP/1.1 abc OK\r\n\r\n',
  'HTTP/1.1 304 Not Modified\r\nContent-Length: 5\r\n\r\n'
]

describe('HTTPParser beside Node\'s', () => {
  it('has Node\'s constants', () => {
    const constants = (Parser: typeof HTTPParser): unknown => Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(Parser))
      .filter(([name]) => /^k|REQUEST|RESPONSE/.test(name)).map(([name, descriptor]) => [name, descriptor.value]))
    expect(constants(HTTPParser)).toEqual(constants(NodeParser))
    expect(HTTPParser.name).toBe('HTTPParser')
  })

  it('reads requests as Node does, whole and split', () => {
    for (const request of REQUESTS) for (const chunks of splits(request)) same('REQUEST', chunks)
  })

  it('reads responses as Node does, whole and split', () => {
    for (const response of RESPONSES) for (const chunks of splits(response)) same('RESPONSE', chunks)
  })

  it('skips a body or takes an upgrade as kOnHeadersComplete answers', () => {
    const head = 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabcHTTP/1.1 200 OK\r\n\r\n'
    for (const answer of [undefined, 0, 1, 2, true, 'x', 3]) same('RESPONSE', [head], { onHeadersComplete: () => answer })
  })

  it('bounds the header bytes and the chunk extensions as Node does', () => {
    const request = 'GET /aaaaaaaaaa HTTP/1.1\r\nName: value\r\n\r\n'
    for (const maxHeaderSize of [1, 10, 11, 20, 21, 22, 100]) for (const chunks of splits(request)) same('REQUEST', chunks, { maxHeaderSize })
    same('REQUEST', [`GET / HTTP/1.1\r\nX: ${'y'.repeat(17000)}\r\n\r\n`])
    for (const size of [16000, 16384, 16385, 20000]) same('REQUEST', [`POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n1;${'e'.repeat(size)}\r\na\r\n0\r\n\r\n`])
  })

  it('accepts what each lenient flag lets through', () => {
    const inputs = [
      'GET / HTTP/1.1\r\nX: \x01\r\n\r\n', 'GET / HTTP/1.1\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n',
      'GET / HTTP/5.0\r\n\r\n', 'GET / HTTP/1.1\r\nConnection: close\r\n\r\nGET / HTTP/1.1\r\n\r\n', 'GET / HTTP/1.1\nX: 1\n\n',
      'POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n1 \r\na\r\n0\r\n\r\n', 'POST / HTTP/1.1\r\nTransfer-Encoding: gzip\r\n\r\nx'
    ]
    for (const lenient of [0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1023]) for (const input of inputs) same('REQUEST', [input], { lenient })
  })

  it('throws what a callback throws, and then answers as Node\'s does', () => {
    const request = 'POST / HTTP/1.1\r\nContent-Length: 2\r\n\r\nab'
    for (const throwIn of ['headersComplete', 'body', 'complete'] as const) same('REQUEST', [request, request], { throwIn })
  })

  // Beside Node's parser on Linux.
  it.runIf(HOST_IS_LINUX)('pauses and resumes as Node\'s does', () => {
    const request = 'POST / HTTP/1.1\r\nContent-Length: 2\r\n\r\nab'
    for (const pauseIn of ['headersComplete', 'body'] as const) same('REQUEST', [request, request], { pauseIn })
  })

  it('agrees on thousands of damaged and randomly split inputs', () => {
    let seed = 7
    const random = (below: number): number => { seed = (seed * 48271) % 2147483647; return seed % below }
    const bits = ['\r\n', '\n', ' ', ':', 'chunked', 'Content-Length: 4\r\n', 'Transfer-Encoding: chunked\r\n', '0\r\n\r\n', '\0', 'é', 'HTTP/1.1', 'Upgrade: x\r\n', 'Connection: upgrade\r\n', ';', 'ffffffffffffffff']
    for (let round = 0; round < 4000; round++) {
      const type = random(2) === 0 ? 'REQUEST' : 'RESPONSE'
      const bases = type === 'REQUEST' ? REQUESTS : RESPONSES
      let input = bases[random(bases.length)]! + (random(2) === 0 ? bases[random(bases.length)]! : '')
      for (let edit = random(4); edit > 0; edit--) {
        const at = random(input.length + 1)
        input = input.slice(0, at) + (random(2) === 0 ? bits[random(bits.length)]! : '') + input.slice(at + random(4))
      }
      const chunks: string[] = []
      for (let at = 0; at < input.length;) { const size = 1 + random(random(2) === 0 ? 8 : 200); chunks.push(input.slice(at, at + size)); at += size }
      same(type, chunks)
    }
  })

  it('takes any ArrayBufferView, and lets a callback drive another parser', () => {
    const outer = new HTTPParser()
    outer.initialize(HTTPParser.REQUEST, {})
    const seen: unknown[] = []
    outer[HTTPParser.kOnBody] = (chunk: Uint8Array) => {
      const inner = new HTTPParser()
      inner.initialize(HTTPParser.RESPONSE, {})
      inner[HTTPParser.kOnBody] = (body: Uint8Array) => { seen.push(body.toString()) }
      inner.execute(chunk)
      seen.push('after')
    }
    const message = Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok')
    const request = Buffer.concat([Buffer.from(`POST / HTTP/1.1\r\nContent-Length: ${String(message.length)}\r\n\r\n`), message])
    expect(outer.execute(new DataView(request.buffer, request.byteOffset, request.length))).toBe(request.length)
    expect(seen).toEqual(['ok', 'after'])
    expect(() => outer.execute('text' as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('answers nothing once closed, as Node\'s does', () => {
    const closed = (Parser: typeof HTTPParser): unknown[] => {
      const parser = new Parser()
      parser.initialize(Parser.REQUEST, {})
      parser.free()
      parser.remove()
      const before = [parser.execute(Buffer.from('GET ')), parser.getCurrentBuffer(), parser.unconsume()]
      parser.close()
      return [...before, parser.execute(Buffer.from('G')), parser.finish(), parser.getCurrentBuffer(), parser.pause(), parser.resume()]
        .map((value) => ArrayBuffer.isView(value) ? Array.from(value as Uint8Array) : value)
    }
    expect(closed(HTTPParser)).toEqual(closed(NodeParser))
  })
})

describe('a host that will not compile the parser synchronously', () => {
  afterEach(() => { forgetLlhttpEngine() })

  it('refuses by name while it loads, and parses once it has', async () => {
    forgetLlhttpEngine()
    refuseSynchronousStart(true)
    expect(() => new HTTPParser().initialize(HTTPParser.REQUEST, {})).toThrow(expect.objectContaining({ name: 'OrivonShimError', reason: 'not-built' }))
    await loadLlhttpEngine()
    const parser = new HTTPParser()
    parser.initialize(HTTPParser.REQUEST, {})
    expect(parser.execute(Buffer.from('GET / HTTP/1.1\r\n\r\n'))).toBe(18)
  })
})

describe('a header value with a long run of blanks', () => {
  it('loses its trailing ones at a cost that grows with its length, as Node\'s does', async () => {
    await loadLlhttpEngine()
    const value = `a${' '.repeat(100_000)}\tb`
    const started = performance.now()
    const run = trace(HTTPParser, 'REQUEST', [`GET / HTTP/1.1\r\nx: ${value}  \t\r\n\r\n`], { maxHeaderSize: 200_000 })
    expect(performance.now() - started).toBeLessThan(2000)
    expect(run).toEqual(trace(NodeParser, 'REQUEST', [`GET / HTTP/1.1\r\nx: ${value}  \t\r\n\r\n`], { maxHeaderSize: 200_000 }))
  })
})
