// The legacy module names (`_http_agent`, `_stream_readable`, `_tls_wrap` and the rest) are names Node keeps for classes
// and functions that other modules export. Each target is held to Node 24.11.1's list of keys for its module, to the
// identities Node's own modules have, and, for a member that stands on something a page lacks, to the refusal that
// names it. support.json rows for these modules are held to the same by support-table.test.ts.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import http from '../../../http/http.js'
import { Agent, globalAgent } from '../../../http/agent.js'
import { ClientRequest } from '../../../http/client.js'
import { IncomingMessage } from '../../../http/message.js'
import { OutgoingMessage } from '../../../http/outgoing-message.js'
import { Server, createServer as createHttpServer } from '../../../http/server.js'
import { ServerResponse } from '../../../http/server-response.js'
import { STATUS_CODES } from '../../../http/status-codes.js'
import { validateHeaderName, validateHeaderValue } from '../../../http/header-validation.js'
import { SecureContext, createSecureContext } from '../../../net/tls-context.js'
import { Server as TlsServer, TLSSocket, connect as tlsConnect, createServer as createTlsServer } from '../../../net/tls.js'
import { pageStream } from '../../../tests/support/page-stream.js'
import httpAgent, * as httpAgentNs from '../http-agent.js'
import httpClient, * as httpClientNs from '../http-client.js'
import httpIncoming, * as httpIncomingNs from '../http-incoming.js'
import httpOutgoing, * as httpOutgoingNs from '../http-outgoing.js'
import httpServer, * as httpServerNs from '../http-server.js'
import httpCommon, * as httpCommonNs from '../http-common.js'
import streamDuplex, * as streamDuplexNs from '../stream-duplex.js'
import streamReadable, * as streamReadableNs from '../stream-readable.js'
import streamWritable, * as streamWritableNs from '../stream-writable.js'
import streamPassthrough from '../stream-passthrough.js'
import streamTransform from '../stream-transform.js'
import streamWrap from '../stream-wrap.js'
import tlsCommon, * as tlsCommonNs from '../tls-common.js'
import tlsWrap, * as tlsWrapNs from '../tls-wrap.js'

const nodeRequire = createRequire(import.meta.url)
const node = (name: string): Record<string, unknown> => nodeRequire(`node:${name}`) as Record<string, unknown>

/** The named exports a module namespace has beyond `default`. */
const names = (namespace: object): string[] => Object.keys(namespace).filter((name) => name !== 'default').sort()

/** A name read from a module's default export. */
const read = (module: unknown, name: string): unknown => (module as Record<string, unknown>)[name]

/** The refusal a call to `member` throws, or the call's answer. */
function refusal (member: unknown): unknown {
  try { return (member as () => unknown)() } catch (error) { return error }
}

describe('_http_agent, _http_client, _http_incoming and _http_outgoing', () => {
  it('list the names Node lists', () => {
    expect(Object.keys(httpAgent)).toEqual(Object.keys(node('_http_agent')))
    expect(Object.keys(httpClient)).toEqual(Object.keys(node('_http_client')))
    expect(Object.keys(httpIncoming)).toEqual(Object.keys(node('_http_incoming')))
    expect(Object.keys(httpOutgoing)).toEqual(Object.keys(node('_http_outgoing')))
    expect(names(httpAgentNs)).toEqual(['Agent', 'globalAgent'])
    expect(names(httpClientNs)).toEqual(['ClientRequest'])
    expect(names(httpIncomingNs)).toEqual(['IncomingMessage', 'readStart', 'readStop'])
    expect(names(httpOutgoingNs)).toEqual([...Object.keys(node('_http_outgoing'))].sort())
  })

  it('hold the classes and values `http` holds, as Node\'s do', () => {
    const nodeHttp = node('http')
    expect(node('_http_agent').Agent).toBe(nodeHttp.Agent)
    expect(node('_http_agent').globalAgent).toBe(nodeHttp.globalAgent)
    expect(node('_http_client').ClientRequest).toBe(nodeHttp.ClientRequest)
    expect(node('_http_incoming').IncomingMessage).toBe(nodeHttp.IncomingMessage)
    expect(node('_http_outgoing').OutgoingMessage).toBe(nodeHttp.OutgoingMessage)
    expect(node('_http_outgoing').validateHeaderName).toBe(nodeHttp.validateHeaderName)

    expect(httpAgent.Agent).toBe(Agent)
    expect(httpAgent.Agent).toBe(http.Agent)
    expect(httpAgent.globalAgent).toBe(globalAgent)
    expect(httpAgent.globalAgent).toBe(http.globalAgent)
    expect(httpClient.ClientRequest).toBe(ClientRequest)
    expect(httpClient.ClientRequest).toBe(http.ClientRequest)
    expect(httpIncoming.IncomingMessage).toBe(IncomingMessage)
    expect(httpIncoming.IncomingMessage).toBe(http.IncomingMessage)
    expect(httpOutgoing.OutgoingMessage).toBe(OutgoingMessage)
    expect(httpOutgoing.OutgoingMessage).toBe(http.OutgoingMessage)
    expect(httpOutgoing.validateHeaderName).toBe(validateHeaderName)
    expect(httpOutgoing.validateHeaderValue).toBe(validateHeaderValue)
    expect(httpOutgoing.validateHeaderName).toBe(http.validateHeaderName)
  })

  it('give the two option keys symbols of the names Node gives them', () => {
    expect([httpOutgoing.kHighWaterMark.description, httpOutgoing.kUniqueHeaders.description]).toEqual([(node('_http_outgoing').kHighWaterMark as symbol).description, (node('_http_outgoing').kUniqueHeaders as symbol).description])
    expect(typeof httpOutgoing.kHighWaterMark).toBe('symbol')
    expect(httpOutgoing.kHighWaterMark).not.toBe(httpOutgoing.kUniqueHeaders)
  })
})

describe('_http_server', () => {
  const nodeServer = node('_http_server')

  it('lists the names Node lists but the ones that stand on the connection listener and the parser, which refuse by name', () => {
    const present = Object.keys(nodeServer).filter((name) => name !== '_connectionListener')
    expect(Object.keys(httpServer).sort()).toEqual([...present].sort())
    for (const name of present) expect(names(httpServerNs)).toContain(name)
    expect(names(httpServerNs)).toContain('_connectionListener')
  })

  it('holds the server, the response and the status table `http` holds', () => {
    expect(httpServer.Server).toBe(Server)
    expect(httpServer.ServerResponse).toBe(ServerResponse)
    expect(httpServer.ServerResponse).toBe(http.ServerResponse)
    expect(httpServer.STATUS_CODES).toBe(STATUS_CODES)
    expect(httpServer.STATUS_CODES).toEqual(nodeServer.STATUS_CODES)
    expect(typeof createHttpServer).toBe('function')
    expect(String((httpServer.kServerResponse as symbol).description)).toBe(String((nodeServer.kServerResponse as symbol).description))
    expect(String((httpServer.kConnectionsCheckingInterval as symbol).description)).toBe(String((nodeServer.kConnectionsCheckingInterval as symbol).description))
  })

  it('refuses `_connectionListener` by name, where Node\'s is the function that serves a connection', () => {
    expect(typeof nodeServer._connectionListener).toBe('function')
    expect(refusal(read(httpServer, '_connectionListener'))).toMatchObject({ name: 'OrivonShimError', api: '_http_server._connectionListener' })
    expect(refusal(httpServerNs._connectionListener)).toMatchObject({ name: 'OrivonShimError', api: '_http_server._connectionListener' })
  })

  it('refuses a name Node\'s module lacks, by name', () => {
    expect(refusal(read(httpServer, 'noSuchMember'))).toMatchObject({ name: 'OrivonShimError', api: '_http_server.noSuchMember' })
  })
})

describe('_http_common', () => {
  const nodeCommon = node('_http_common')

  it('holds the names Node holds but the two that stand on its native parser', () => {
    const parser = ['HTTPParser', 'freeParser']
    const rest = Object.keys(nodeCommon).filter((name) => !parser.includes(name)).sort()
    expect(Object.keys(httpCommon).sort()).toEqual(rest)
    for (const name of parser) expect(names(httpCommonNs)).toContain(name)
  })

  it('refuses `HTTPParser` and `freeParser` by name, and reads `parsers` as undefined', () => {
    for (const name of ['HTTPParser', 'freeParser']) {
      expect([name, typeof nodeCommon[name]]).toEqual([name, 'function'])
      expect([name, refusal(read(httpCommon, name))]).toEqual([name, expect.objectContaining({ name: 'OrivonShimError', api: `_http_common.${name}`, reason: 'not-applicable' })])
    }
    expect(typeof nodeCommon.parsers).toBe('object')
    expect(read(httpCommon, 'parsers')).toBeUndefined()
  })

  it('lists the methods in the order Node lists them, and `http.METHODS` is that list sorted', () => {
    expect(httpCommon.methods).toEqual(nodeCommon.methods)
    expect(httpCommon.methods).toHaveLength(35)
    expect([...httpCommon.methods].sort()).toEqual(http.METHODS)
    expect(http.METHODS).toEqual(node('http').METHODS)
  })

  it('holds the same expressions and the same constants', () => {
    for (const name of ['chunkExpression', 'continueExpression'] as const) {
      expect([name, httpCommon[name].source, httpCommon[name].flags]).toEqual([name, (nodeCommon[name] as RegExp).source, (nodeCommon[name] as RegExp).flags])
    }
    expect(httpCommon.CRLF).toBe(nodeCommon.CRLF)
    expect((httpCommon.kIncomingMessage as symbol).description).toBe((nodeCommon.kIncomingMessage as symbol).description)
  })
})

describe('_stream_duplex, _stream_readable, _stream_writable, _stream_passthrough and _stream_transform', () => {
  it('are the stream classes, as Node\'s are', () => {
    const nodeStream = node('stream') as unknown as typeof import('node:stream')
    expect(node('_stream_duplex')).toBe(nodeStream.Duplex)
    expect(node('_stream_readable')).toBe(nodeStream.Readable)
    expect(node('_stream_writable')).toBe(nodeStream.Writable)
    expect(node('_stream_passthrough')).toBe(nodeStream.PassThrough)
    expect(node('_stream_transform')).toBe(nodeStream.Transform)

    expect(streamDuplex).toBe(pageStream.Duplex)
    expect(streamReadable).toBe(pageStream.Readable)
    expect(streamWritable).toBe(pageStream.Writable)
    expect(streamPassthrough).toBe(pageStream.PassThrough)
    expect(streamTransform).toBe(pageStream.Transform)
  })

  it('lists, as named exports, the statics of the class that Node lists', () => {
    expect(names(streamDuplexNs)).toEqual(['from', 'fromWeb', 'toWeb'])
    expect(names(streamReadableNs)).toEqual(['ReadableState', '_fromList', 'from', 'fromWeb', 'toWeb', 'wrap'])
    expect(names(streamWritableNs)).toEqual(['WritableState', 'fromWeb', 'toWeb'])
    for (const [module, nodeName] of [[streamDuplexNs, '_stream_duplex'], [streamReadableNs, '_stream_readable'], [streamWritableNs, '_stream_writable']] as const) {
      expect(names(module)).toEqual(expect.arrayContaining(Object.keys(node(nodeName)).sort()))
    }
  })

  it('takes each static from the class, and every one is a function there as in Node', () => {
    const statics = (namespace: object, name: string): unknown => (namespace as Record<string, unknown>)[name]
    for (const name of ['from', 'ReadableState', '_fromList', 'wrap', 'fromWeb', 'toWeb']) {
      expect([name, statics(streamReadableNs, name)]).toEqual([name, (pageStream.Readable as unknown as Record<string, unknown>)[name]])
    }
    for (const name of ['WritableState', 'fromWeb', 'toWeb']) {
      expect([name, statics(streamWritableNs, name)]).toEqual([name, (pageStream.Writable as unknown as Record<string, unknown>)[name]])
    }
    for (const name of ['from', 'fromWeb', 'toWeb']) {
      expect([name, statics(streamDuplexNs, name)]).toEqual([name, (pageStream.Duplex as unknown as Record<string, unknown>)[name]])
    }
    for (const [namespace, nodeName] of [[streamDuplexNs, '_stream_duplex'], [streamReadableNs, '_stream_readable'], [streamWritableNs, '_stream_writable']] as const) {
      for (const name of names(namespace)) expect([nodeName, name, typeof statics(namespace, name)]).toEqual([nodeName, name, typeof (node(nodeName) as Record<string, unknown>)[name]])
    }
  })
})

describe('_stream_wrap', () => {
  it('is a function of the name and arity Node\'s has, and refuses by name when called or constructed', () => {
    const nodeWrap = ((): unknown => { const emit = process.emitWarning; process.emitWarning = (): void => {}; try { return nodeRequire('node:_stream_wrap') } finally { process.emitWarning = emit } })() as { name: string, length: number }
    expect([typeof streamWrap, streamWrap.name, streamWrap.length]).toEqual(['function', nodeWrap.name, nodeWrap.length])
    expect(Object.keys(streamWrap)).toEqual(Object.keys(nodeWrap))
    for (const call of [(): unknown => streamWrap({}), (): unknown => new (streamWrap as unknown as new (stream: unknown) => unknown)({})]) {
      expect(refusal(call)).toMatchObject({ name: 'OrivonShimError', api: '_stream_wrap' })
    }
  })
})

describe('_tls_common and _tls_wrap', () => {
  it('list the names Node lists', () => {
    expect(Object.keys(tlsCommon).sort()).toEqual(Object.keys(node('_tls_common')).sort())
    expect(Object.keys(tlsWrap).sort()).toEqual(Object.keys(node('_tls_wrap')).sort())
    expect(names(tlsCommonNs)).toEqual(['SecureContext', 'createSecureContext', 'translatePeerCertificate'])
    expect(names(tlsWrapNs)).toEqual(['Server', 'TLSSocket', 'connect', 'createServer'])
  })

  it('hold the classes and functions `tls` holds', () => {
    expect(tlsCommon.SecureContext).toBe(SecureContext)
    expect(tlsCommon.createSecureContext).toBe(createSecureContext)
    expect(node('_tls_common').createSecureContext).toBe(node('tls').createSecureContext)
    expect(tlsWrap.Server).toBe(TlsServer)
    expect(tlsWrap.TLSSocket).toBe(TLSSocket)
    expect(tlsWrap.connect).toBe(tlsConnect)
    expect(tlsWrap.createServer).toBe(createTlsServer)
  })
})
