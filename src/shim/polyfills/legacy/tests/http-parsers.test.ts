// `parsers` and `freeParser` beside Node 24.11.1's own: a parser taken from the pool builds the message, pushes its body
// into it and answers `onIncoming`, and goes back to the pool.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import * as shim from '../http-common.js'

const node = createRequire(import.meta.url)('node:_http_common') as typeof shim

type Common = Pick<typeof shim, 'parsers' | 'freeParser' | 'HTTPParser'>

async function message (common: Common, type: 'REQUEST' | 'RESPONSE', input: string, joinDuplicateHeaders: boolean | null = null): Promise<unknown> {
  const parser = common.parsers.alloc() as any
  parser.initialize(common.HTTPParser[type], {})
  const socket: Record<string, unknown> = { readable: true, paused: 0, pause () {}, resume () {} }
  parser.socket = socket
  parser.joinDuplicateHeaders = joinDuplicateHeaders
  socket.parser = parser
  const seen: unknown[] = []
  let done!: Promise<unknown>
  parser.onIncoming = (incoming: any, keepAlive: boolean) => {
    const chunks: string[] = []
    done = new Promise((resolve) => {
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
      incoming.on('end', () => resolve([chunks.join(''), incoming.complete, { ...incoming.trailers }, incoming.rawTrailers]))
    })
    const { httpVersion, httpVersionMajor, method, url, statusCode, statusMessage, upgrade, rawHeaders } = incoming
    seen.push({ httpVersion, httpVersionMajor, method, url, statusCode, statusMessage, upgrade, rawHeaders, headers: { ...incoming.headers }, keepAlive, socket: incoming.socket === socket })
    return 0
  }
  seen.push(parser.execute(Buffer.from(input)), await done)
  const req: { parser: unknown } = { parser }
  common.freeParser(parser, req, socket as { parser?: unknown })
  return [seen, req.parser, socket.parser, parser.incoming, parser.socket, parser.onIncoming, parser.maxHeaderPairs, common.parsers.list.includes(parser)]
}

describe('_http_common parsers', () => {
  it('is Node\'s free list', () => {
    const shape = (common: Common): unknown => [Object.keys(common.parsers), common.parsers.name, common.parsers.max, common.freeParser.name, common.parsers.constructor.name]
    expect(shape(shim)).toEqual(shape(node))
  })

  it('reads a message through onIncoming as Node\'s parser does', async () => {
    const cases: Array<['REQUEST' | 'RESPONSE', string]> = [
      ['REQUEST', 'POST /a?b HTTP/1.1\r\nHost: h\r\nHost: other\r\nCookie: a=1\r\nCookie: b=2\r\nContent-Length: 3\r\n\r\nabc'],
      ['REQUEST', 'POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhi\r\n0\r\nX-T: v\r\n\r\n'],
      ['RESPONSE', 'HTTP/1.0 201 Made Here\r\nSet-Cookie: a\r\nSet-Cookie: b\r\nContent-Length: 2\r\n\r\nok']
    ]
    for (const [type, input] of cases) expect(await message(shim, type, input)).toEqual(await message(node, type, input))
  })

  it('combines repeated headers of a response and of a request as Node does, with joinDuplicateHeaders and without', async () => {
    const lines = ['Content-Type', 'User-Agent', 'Age', 'Server', 'ETag', 'Host', 'Cookie', 'Set-Cookie', 'X-A']
      .map((name) => `${name}: 1\r\n${name}: 2\r\n`).join('')
    for (const join of [false, true]) {
      for (const [type, start] of [['REQUEST', 'GET / HTTP/1.1'], ['RESPONSE', 'HTTP/1.1 200 OK']] as const) {
        const input = `${start}\r\n${lines}Content-Length: 0\r\n\r\n`
        expect(await message(shim, type, input, join)).toEqual(await message(node, type, input, join))
      }
    }
  })

  it('hands a freed parser out again, and drops one past its max', () => {
    const first = shim.parsers.alloc()
    shim.freeParser(first)
    expect(shim.parsers.alloc()).toBe(first)
    const max = shim.parsers.max
    shim.parsers.max = 0
    expect(shim.parsers.free(first)).toBe(false)
    shim.parsers.max = max
    shim.freeParser(null)
  })
})
