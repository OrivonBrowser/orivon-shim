// The helpers `_http_common`, `_http_incoming` and `_http_server` hold, each run beside Node 24.11.1's own: the two header
// checks over every byte and over generated strings, `prepareError`, `readStart` and `readStop` on a socket that records
// what it is asked, and `storeHTTPOptions` and `httpServerPreClose` on a bare object, as Node calls them on a server.

import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { IncomingMessage } from '../../../http/message.js'
import { ServerResponse } from '../../../http/server-response.js'
import * as common from '../http-common.js'
import * as incoming from '../http-incoming.js'
import * as serverModule from '../http-server.js'

const nodeRequire = createRequire(import.meta.url)
const nodeCommon = nodeRequire('node:_http_common') as typeof common
const nodeIncoming = nodeRequire('node:_http_incoming') as typeof incoming
const nodeServer = nodeRequire('node:_http_server') as unknown as typeof serverModule

/** A repeatable stream of numbers, so a failure names the input that caused it. */
function generator (seed: number): () => number {
  let state = seed >>> 0
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 }
}

/** What a call answers or the error it throws, as a value that compares. */
function outcome (fn: () => unknown): unknown {
  try {
    return { returned: fn() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { thrown: name, code, message }
  }
}

describe('_http_common header checks', () => {
  const nextNumber = generator(0xC0FFEE)
  const alphabet = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code)).join('') + 'Ā \u{1F600}'
  const generated = Array.from({ length: 600 }, () => {
    let value = ''
    for (let length = Math.floor(nextNumber() * 24); length > 0; length--) value += alphabet[Math.floor(nextNumber() * alphabet.length)]
    return value
  })
  // Token characters only, long and short, so the lookup table and the pattern each answer true as well as false.
  const tokenOnly = Array.from({ length: 200 }, () => {
    const token = "!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    let value = ''
    for (let length = 1 + Math.floor(nextNumber() * 20); length > 0; length--) value += token[Math.floor(nextNumber() * token.length)]
    return value
  })

  it('_checkIsHttpToken answers every single character as Node does', () => {
    const wrong = [...alphabet].filter((one) => common._checkIsHttpToken(one) !== nodeCommon._checkIsHttpToken(one))
    expect(wrong).toEqual([])
  })

  it('_checkIsHttpToken answers generated strings of the lengths each of Node\'s two branches reads, as Node does', () => {
    const wrong = [...generated, ...tokenOnly, '', 'a'.repeat(9), 'a'.repeat(10), 'a'.repeat(11), 'a'.repeat(9) + ' ', 'a'.repeat(10) + ' ']
      .filter((value) => common._checkIsHttpToken(value) !== nodeCommon._checkIsHttpToken(value))
    expect(wrong).toEqual([])
    expect(tokenOnly.filter((value) => nodeCommon._checkIsHttpToken(value)).length).toBeGreaterThan(150)
  })

  it('_checkIsHttpToken answers a value that is no string as Node does', () => {
    for (const value of [undefined, null, 5, {}, [], ['a'], true]) {
      expect([value, outcome(() => common._checkIsHttpToken(value as never))]).toEqual([value, outcome(() => nodeCommon._checkIsHttpToken(value as never))])
    }
  })

  it('_checkInvalidHeaderChar answers every single character and generated strings as Node does', () => {
    const wrong = [...[...alphabet], ...generated, 'a b', 'a\tb', 'a\nb', 'a\x7fb', 'é'].filter((value) => common._checkInvalidHeaderChar(value) !== nodeCommon._checkInvalidHeaderChar(value))
    expect(wrong).toEqual([])
    expect(common._checkInvalidHeaderChar('a\nb')).toBe(true)
    expect(common._checkInvalidHeaderChar('a\tb')).toBe(false)
  })

  it('_checkInvalidHeaderChar answers a value that is no string as Node does', () => {
    for (const value of [undefined, null, 5, {}, ['a']]) {
      expect([value, outcome(() => common._checkInvalidHeaderChar(value as never))]).toEqual([value, outcome(() => nodeCommon._checkInvalidHeaderChar(value as never))])
    }
  })
})

describe('_http_common prepareError and isLenient', () => {
  it('prepareError sets the packet and rewrites the message of an error with a reason, as Node does', () => {
    const parser = { getCurrentBuffer: () => 'current' }
    for (const make of [() => Object.assign(new Error('x'), { reason: 'Invalid method' }), () => new Error('y'), () => Object.assign(new Error('z'), { reason: 5 })]) {
      const own = make()
      const theirs = make()
      common.prepareError(own, parser)
      nodeCommon.prepareError(theirs, parser)
      expect({ message: own.message, rawPacket: (own as { rawPacket?: unknown }).rawPacket }).toEqual({ message: theirs.message, rawPacket: (theirs as { rawPacket?: unknown }).rawPacket })
    }
    const given = Object.assign(new Error('q'), { reason: 'r' })
    common.prepareError(given, parser, 'packet')
    expect(given).toMatchObject({ message: 'Parse Error: r', rawPacket: 'packet' })
  })

  it('isLenient answers false, as Node does without --insecure-http-parser', () => {
    expect(common.isLenient()).toBe(false)
    expect(common.isLenient()).toBe(nodeCommon.isLenient())
  })
})

/** A socket that records the calls a reader makes on it. */
function recordingSocket (fields: { _paused?: boolean, readable?: boolean }): { calls: string[], resume: () => void, pause: () => void, _paused?: boolean, readable?: boolean } {
  const calls: string[] = []
  return { ...fields, calls, resume: () => { calls.push('resume') }, pause: () => { calls.push('pause') } }
}

describe('_http_incoming readStart and readStop', () => {
  const sockets: Array<[string, { _paused?: boolean, readable?: boolean } | null | undefined]> = [
    ['a readable socket', { readable: true }],
    ['a readable socket that is paused', { readable: true, _paused: true }],
    ['a socket that is no longer readable', { readable: false }],
    ['a socket with no state', {}],
    ['no socket', null],
    ['undefined', undefined]
  ]

  it.each(sockets)('readStart and readStop on %s call what they call in Node', (_name, fields) => {
    for (const fn of ['readStart', 'readStop'] as const) {
      const own = fields === null || fields === undefined ? fields : recordingSocket(fields)
      const theirs = fields === null || fields === undefined ? fields : recordingSocket(fields)
      incoming[fn](own as never)
      nodeIncoming[fn](theirs as never)
      expect([fn, own?.calls]).toEqual([fn, theirs?.calls])
    }
  })

  it('resumes a socket that is readable and not paused, and pauses one that has any state', () => {
    const socket = recordingSocket({ readable: true })
    incoming.readStart(socket)
    incoming.readStop(socket)
    expect(socket.calls).toEqual(['resume', 'pause'])
  })
})

/** The fields `storeHTTPOptions` leaves on a server, with the two classes under the names of their symbols. */
function stored (options: object): unknown {
  const target: Record<string | symbol, unknown> = { listenerCount: () => 1 }
  const result = outcome(() => { serverModule.storeHTTPOptions.call(target as never, options as never) })
  return { result, fields: snapshot(target) }
}

function snapshot (target: Record<string | symbol, unknown>): unknown {
  const named = Object.fromEntries(Object.entries(target).filter(([key, value]) => typeof value !== 'function' && !(key === 'maxHeaderSize' && value === undefined)))
  const symbols = Object.fromEntries(Object.getOwnPropertySymbols(target).map((symbol) => [symbol.description, typeof target[symbol]]))
  return { named, symbols, upgrade: typeof target.shouldUpgradeCallback }
}

function nodeStored (options: object): unknown {
  const target: Record<string | symbol, unknown> = { listenerCount: () => 1 }
  const result = outcome(() => { nodeServer.storeHTTPOptions.call(target as never, options as never) })
  return { result, fields: snapshot(target) }
}

describe('_http_server storeHTTPOptions', () => {
  const cases: Array<[string, object]> = [
    ['no options', {}],
    ['every option', { maxHeaderSize: 99, insecureHTTPParser: true, requestTimeout: 100, headersTimeout: 50, keepAliveTimeout: 7, keepAliveTimeoutBuffer: 3, connectionsCheckingInterval: 9, requireHostHeader: false, joinDuplicateHeaders: true, rejectNonStandardBodyWrites: true, shouldUpgradeCallback () { return true } }],
    ['a request timeout of 0, which leaves the headers timeout alone', { requestTimeout: 0 }],
    ['a headers timeout past a request timeout of 0', { requestTimeout: 0, headersTimeout: 20 }],
    ['a headers timeout past the request timeout', { requestTimeout: 10, headersTimeout: 20 }],
    ['a negative maxHeaderSize', { maxHeaderSize: -1 }],
    ['a maxHeaderSize that is no number', { maxHeaderSize: 'x' }],
    ['a fractional maxHeaderSize', { maxHeaderSize: 1.5 }],
    ['an insecureHTTPParser that is no boolean', { insecureHTTPParser: 1 }],
    ['a requestTimeout that is a string', { requestTimeout: '1' }],
    ['an infinite requestTimeout', { requestTimeout: Infinity }],
    ['a requestTimeout past the safe integers', { requestTimeout: 2 ** 53 }],
    ['a negative keepAliveTimeout', { keepAliveTimeout: -1 }],
    ['a keepAliveTimeoutBuffer', { keepAliveTimeoutBuffer: 5 }],
    ['a negative connectionsCheckingInterval', { connectionsCheckingInterval: -1 }],
    ['a requireHostHeader that is no boolean', { requireHostHeader: 'x' }],
    ['a joinDuplicateHeaders that is no boolean', { joinDuplicateHeaders: 0 }],
    ['a rejectNonStandardBodyWrites that is no boolean', { rejectNonStandardBodyWrites: 'a' }],
    ['a shouldUpgradeCallback that is no function', { shouldUpgradeCallback: 5 }]
  ]

  it.each(cases)('with %s it stores or throws what Node does', (_name, options) => {
    expect(stored(options)).toEqual(nodeStored(options))
  })

  it('stores the two classes under the symbols `_http_common` and `_http_server` name, the default classes when none is given', () => {
    const target: Record<symbol, unknown> = {}
    serverModule.storeHTTPOptions.call(target as never, {} as never)
    expect(target[common.kIncomingMessage]).toBe(IncomingMessage)
    expect(target[serverModule.kServerResponse]).toBe(ServerResponse)
    class Own extends IncomingMessage {}
    serverModule.storeHTTPOptions.call(target as never, { IncomingMessage: Own } as never)
    expect(target[common.kIncomingMessage]).toBe(Own)
  })

  it('gives a server with no option the callback that answers whether an upgrade listener is there', () => {
    const target = { listenerCount: vi.fn((name: string) => name === 'upgrade' ? 1 : 0) } as Record<string, unknown>
    serverModule.storeHTTPOptions.call(target as never, {} as never)
    expect((target.shouldUpgradeCallback as () => boolean).call(target)).toBe(true)
    expect(target.listenerCount).toHaveBeenCalledWith('upgrade')
  })
})

describe('_http_server httpServerPreClose and setupConnectionsTracking', () => {
  it('httpServerPreClose closes the idle connections and clears the sweep interval, as Node\'s does', () => {
    for (const module of [serverModule, nodeServer]) {
      const closed = vi.fn()
      const server = { closeIdleConnections: closed, [module.kConnectionsCheckingInterval]: undefined }
      module.httpServerPreClose(server as never)
      expect(closed).toHaveBeenCalledTimes(1)
    }
  })

  it('setupConnectionsTracking is a function of the arity Node gives it, and starts no timer', () => {
    expect(serverModule.setupConnectionsTracking.length).toBe(nodeServer.setupConnectionsTracking.length)
    const timers = vi.spyOn(globalThis, 'setInterval')
    serverModule.setupConnectionsTracking.call({})
    expect(timers).not.toHaveBeenCalled()
    timers.mockRestore()
  })
})
