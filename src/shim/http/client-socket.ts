// What a `ClientRequest` does with the socket it was given: the response parser, the socket's listeners and the hand-back
// of a kept-alive connection to its agent. Follows Node 24.11.1's lib/_http_client.js and lib/_http_common.js (MIT,
// Copyright Joyent, Inc. and other Node contributors), over llhttp as Node does (../llhttp/).
//
// Each listener runs in the async context the request was made in, whichever request a pooled socket was dialled for.

import { Buffer } from 'buffer'
import { combineHeaders, type ParsedResponseHead } from './parser.js'
import { HTTPParser } from '../llhttp/http-parser.js'
import { IncomingMessage } from './message.js'
import { markStreamSite } from '../other-site.js'
import { connResetError, toNodeError } from '../node-errors.js'
import { fromEventLoop } from '../uncaught.js'
import type { AsyncResource } from '../polyfills/async-resource.js'
import type { PooledSocket } from './agent.js'
import type { ClientRequest } from './client.js'

export interface ClientSocketState {
  readonly context: AsyncResource
  /** What `destroy(error)` was called with, for the error the request reports. */
  error?: Error | undefined
  wantsTimeout?: boolean
  /** Adds the 'timeout' listener once a socket is there. */
  listenTimeout?: (() => void) | undefined
}

/** `process.nextTick`, or a microtask in a realm with no `process`; what `run` throws is the uncaught exception. */
export function nextTick (run: () => void): void {
  const tick = (globalThis as { process?: { nextTick?: (callback: () => void) => void } }).process?.nextTick
  if (typeof tick === 'function') tick(() => { fromEventLoop(run) })
  else queueMicrotask(() => { fromEventLoop(run) })
}

/** Reads and drops a response nobody will: the socket has to drain to be used again. */
export function dumpResponse (response: IncomingMessage): void {
  response.removeAllListeners('data')
  response.resume()
}

const RESPONSE = 2
const LENIENT_ALL = 0x3ff

/** A response's head from llhttp's flat name and value list, the headers combined as Node's `IncomingMessage` does. */
function headOf (major: number, minor: number, pairs: readonly string[], statusCode: number, statusMessage: string, join: boolean): ParsedResponseHead {
  const { headers } = combineHeaders(pairs, join)
  return { httpVersion: `${major}.${minor}`, statusCode, statusMessage, headers, rawHeaders: [...pairs] }
}

function informationOf (head: ParsedResponseHead): Record<string, unknown> {
  const [major, minor] = head.httpVersion.split('.')
  return {
    statusCode: head.statusCode,
    statusMessage: head.statusMessage,
    httpVersion: head.httpVersion,
    httpVersionMajor: Number(major),
    httpVersionMinor: Number(minor),
    headers: head.headers,
    rawHeaders: head.rawHeaders
  }
}

function pairsOf (raw: readonly string[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  for (let at = 0; at + 1 < raw.length; at += 2) pairs.push([raw[at] as string, raw[at + 1] as string])
  return pairs
}

/** 100 and 102 to 199: a final response follows. */
const informational = (status: number): boolean => status >= 100 && status < 200 && status !== 101

/** The request's response parser; throws where the engine cannot start, before the request touches the socket. */
export function responseParser (request: ClientRequest): HTTPParser {
  const parser = new HTTPParser()
  parser.initialize(RESPONSE, {}, request.maxHeaderSize ?? 0, request.insecureHTTPParser === true ? LENIENT_ALL : 0)
  return parser
}

export function attachSocket (request: ClientRequest, socket: PooledSocket, started: HTTPParser): void {
  const context = request._state.context
  const bind = <F extends (...args: never[]) => void> (run: F): F => context.bind(run) as unknown as F
  let hadError = false
  let complete = false
  let upgraded = false
  let parser: HTTPParser | null = null
  /** The headers llhttp flushed early, then the trailers once the head is done. */
  let pending: string[] = []
  let current: IncomingMessage | null = null

  const emitError = (error: Error): void => {
    hadError = true
    request.observed?.done(error)
    request.emit('error', error)
  }

  const onData = bind((chunk: Uint8Array): void => {
    const running = parser
    if (running === null) return
    const parsed = running.execute(chunk)
    if (parsed instanceof Error) {
      Object.assign(parsed, { message: `Parse Error: ${(parsed as { reason?: string }).reason ?? ''}`, rawPacket: Buffer.from(chunk) })
      detachData()
      socket.destroy()
      hadError = true
      request.observed?.done(parsed)
      request.emit('error', parsed)
      return
    }
    if (upgraded) {
      upgrade(Buffer.from(chunk.subarray(parsed as number)))
    } else if (complete && parser === running) {
      detachData()
    }
  })
  const onDrain = bind((): void => { request._drained() })
  const detachData = (): void => {
    socket.removeListener('data', onData)
    socket.removeListener('end', onEnd)
    socket.removeListener('drain', onDrain)
    closeParser()
  }

  const closeParser = (): void => {
    const done = parser
    parser = null
    // Freed after the call it may be inside of has returned.
    if (done !== null) queueMicrotask(() => { done.close() })
  }

  const finishParser = (): void => {
    parser?.finish()
    closeParser()
  }

  const onEnd = bind((): void => {
    if (!request.res && !hadError) emitError(connResetError('socket hang up'))
    finishParser()
    socket.destroy()
  })

  const onError = bind((error: unknown): void => {
    const failure = toNodeError(error)
    emitError(failure)
    finishParser()
    socket.removeListener('data', onData)
    socket.removeListener('end', onEnd)
    socket.destroy()
  })

  const onClose = bind((): void => {
    const response = request.res
    request.destroyed = true
    if (response) {
      if (!response.complete) response.destroy(connResetError('aborted'))
      request._closed = true
      request.emit('close')
      if (!response.aborted && response.readable) response.push(null)
    } else {
      if (!hadError) emitError(request._state.error ?? connResetError('socket hang up'))
      request._closed = true
      request.emit('close')
    }
    request.outputData.length = 0
    request.observed?.done()
    finishParser()
  })

  const onTimeout = bind((): void => { socket._httpMessage?.emit('timeout') })
  const onResponseTimeout = bind((): void => { request.res?.emit('timeout') })
  const listenTimeout = (): void => {
    if (request.timeoutCb) return
    request.timeoutCb = onTimeout
    socket.once('timeout', onTimeout)
  }

  const release = (): void => {
    if (request.timeoutCb) {
      socket.removeListener('timeout', request.timeoutCb)
      socket.setTimeout?.(0)
      request.timeoutCb = null
    }
    socket.removeListener('close', onClose)
    socket.removeListener('error', onError)
    socket.removeListener('timeout', onResponseTimeout)
    socket.removeListener('drain', onDrain)
    detachData()
    request._state.listenTimeout = undefined
    nextTick(() => {
      request._closed = true
      request.emit('close')
      socket.emit('free')
    })
    request.destroyed = true
    if (request.res) (request.res as { socket: unknown }).socket = null
    // A response paused for a slow reader left the socket paused.
    socket.resume()
  }

  const onResponseEnd = bind((): void => {
    socket.removeListener('timeout', onTimeout)
    socket.removeListener('timeout', onResponseTimeout)
    request._ended = true
    if (!request.shouldKeepAlive) {
      if (socket.writable) {
        socket.once('finish', () => { socket.destroy() })
        socket.end()
      }
    } else if (request.writableFinished && !request.res?.aborted) {
      release()
    }
  })

  const onRequestFinish = bind((): void => {
    if (request.shouldKeepAlive && request._ended) release()
  })

  const onResponse = (head: ParsedResponseHead, keepAlive: boolean, upgradeHead: boolean): number => {
    const response = new IncomingMessage(socket)
    response.joinDuplicateHeaders = request.joinDuplicateHeaders
    response._setHead(head)
    response.req = request
    markStreamSite(response, `${request.protocol}//${String(request.getHeader('host') ?? request.host)}${request.path}`, request.host)
    // What follows is this message's, also when nobody will read it: the first response has had its end.
    current = response
    // A second response: the server answered twice.
    if (request.res) {
      socket.destroy()
      return 0
    }
    const answered = (): void => { request.observed?.answered(head.statusCode, head.statusMessage, head.httpVersion, pairsOf(head.rawHeaders)) }
    if (upgradeHead || request.method === 'CONNECT') {
      answered()
      request.observed?.done()
      response.upgrade = true
      upgraded = true
      request.res = response
      return 2
    }
    if (informational(head.statusCode)) {
      current = null
      if (head.statusCode === 100) request.emit('continue')
      request.emit('information', informationOf(head))
      return 1
    }
    request.res = response
    answered()
    if (request.shouldKeepAlive && !keepAlive && !request.upgradeOrConnect) request.shouldKeepAlive = false
    response.on('end', onResponseEnd)
    request.on('finish', onRequestFinish)
    socket.on('timeout', onResponseTimeout)
    if (request.aborted || !request.emit('response', response)) dumpResponse(response)
    if (request.method === 'HEAD') return 1
    if (head.statusCode === 304) {
      response.complete = true
      return 1
    }
    return 0
  }

  const upgrade = (rest: Buffer): void => {
    const response = request.res as IncomingMessage
    response.complete = true
    detachData()
    socket.removeListener('timeout', onTimeout)
    const event = request.method === 'CONNECT' ? 'connect' : 'upgrade'
    if (request.listenerCount(event) === 0) {
      socket.destroy()
      return
    }
    request.upgradeOrConnect = true
    socket.emit('agentRemove')
    socket.removeListener('close', onClose)
    socket.removeListener('error', onError)
    socket._httpMessage = null
    // Unset "flowing" so the new owner's first 'data' listener starts the flow.
    ;(socket as unknown as { readableFlowing: boolean | null }).readableFlowing = null
    request.emit(event, response, socket, rest)
    request.destroyed = true
    request._closed = true
    request.emit('close')
  }

  parser = started
  const hooks = parser as unknown as Record<number, (...args: never[]) => unknown>
  // The numbered callbacks of Node's parser: early headers and trailers, the head, the body, the end.
  hooks[HTTPParser.kOnHeaders] = (headers: string[]): void => { pending.push(...headers) }
  hooks[HTTPParser.kOnHeadersComplete] = (major: number, minor: number, headers: string[] | undefined, _method: unknown, _url: unknown, status: number, text: string, upgradeHead: boolean, keepAlive: boolean): number => {
    let pairs = headers ?? pending
    pending = []
    const limit = (request.maxHeadersCount ?? 1000) * 2
    if (limit > 0) pairs = pairs.slice(0, limit)
    return onResponse(headOf(major, minor, pairs, status, text, request.joinDuplicateHeaders), keepAlive, upgradeHead)
  }
  hooks[HTTPParser.kOnBody] = (chunk: Buffer): void => { request.observed?.body(chunk); if (current !== null && !current._pushBody(chunk)) socket.pause() }
  hooks[HTTPParser.kOnMessageComplete] = (): void => {
    const response = current
    if (response === null || upgraded) return
    if (pending.length > 0) response._setTrailers(pending)
    pending = []
    complete = true
    request.observed?.done()
    response._pushEnd()
  }

  request.socket = socket as unknown as ClientRequest['socket']
  socket._httpMessage = request
  socket.on('error', onError)
  socket.on('data', onData)
  socket.on('end', onEnd)
  socket.on('close', onClose)
  socket.on('drain', onDrain)
  request._state.listenTimeout = listenTimeout
  if (request.timeout !== undefined || (request.agent as { options?: { timeout?: number } } | null | undefined)?.options?.timeout || request._state.wantsTimeout === true) listenTimeout()
  request.emit('socket', socket)
  request._flush()
}
