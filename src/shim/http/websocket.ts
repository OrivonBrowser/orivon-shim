// http.WebSocket: the WHATWG WebSocket client, which Node 24 exposes as `http.WebSocket`, built over this package's own
// http and https clients (client.ts). The opening handshake is a request with `Upgrade: websocket`, so the
// connection is made as any other request of the app's is, through `orivon.net` under the site's grants (and, for
// `wss:`, through `orivon.net.connectSecure`, where the browser checks the certificate); the page's own WebSocket is
// never used. After the 101 the socket carries RFC 6455 frames: websocket-frames.ts reads them, and this file keeps the
// connection's state, the closing handshake and the events.
//
// No extension is offered, so `extensions` stays empty and no frame is compressed. A connection that ends without a
// closing handshake, a server that breaks the protocol, a refused handshake, a refused connection and an opening
// handshake that is never answered all end the same way: an `error` event, then `close` with code 1006 and `wasClean`
// false.

import type { ClientRequest, RequestSocket } from './client.js'
import type { IncomingMessage } from './message.js'
import { CONNECTION_UPGRADE } from './header-tokens.js'
import { pongSender } from './websocket-pong.js'
import { ErrorEvent, CloseEvent, MessageEvent } from './websocket-events.js'
import { FrameParser, MAX_FRAME_PAYLOAD, appended, OPCODE, ProtocolError, encodeFrame, type Frame } from './websocket-frames.js'
import {
  ABNORMAL_CLOSURE, NO_STATUS_RECEIVED, acceptFor, checkCloseArguments, closePayload, decodeUtf8, newHandshakeKey,
  parseClosePayload, parseWebSocketUrl, readConnectOptions
} from './websocket-protocol.js'
import { codedError, systemError } from '../node-errors.js'
import { frameHere } from '../uncaught.js'
import { inFrame } from '../net/frames.js'

export type WebSocketRequest = (...args: readonly unknown[]) => ClientRequest

/**
 * A caller that hears the handshake, given under this key of the constructor's options. `session.webRequest` of the
 * `electron` package is one (it reads the key by this name, and may not import this folder).
 */
export const HANDSHAKE = Symbol.for('orivon.shim.websocketHandshake')

export interface HandshakeAnswer {
  readonly statusCode: number
  readonly statusMessage: string
  readonly httpVersion: string
  /** Name, value, name, value. */
  readonly rawHeaders: readonly string[]
}

export interface HandshakeHearer {
  /** The `headers` option is every header sent besides the handshake's own: no default is added. */
  readonly exact?: boolean
  /**
   * Called once the connection is made and before anything is sent: resolves with more headers for the `headers`
   * option, or `null` to fail the connection. A connection that is refused never calls it.
   */
  readonly sending?: () => Promise<Record<string, string> | null>
  /**
   * The server's answer, before it is checked. Resolves with the headers, by lower-case name, to check in its place,
   * or `null` to fail the connection.
   */
  readonly answered: (answer: HandshakeAnswer) => Promise<Record<string, string> | null>
}

/** The two clients a WebSocket opens its connection with: `http.request` for `ws:` and `https.request` for `wss:`. */
export interface WebSocketRequests {
  readonly http: WebSocketRequest
  readonly https: WebSocketRequest
}

const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

type EventName = 'open' | 'error' | 'close' | 'message'
type EventHandler = ((event: Event) => unknown) | null

/** A close frame's reason is 123 bytes at most; a failure's own wording is cut to fit. */
const MAX_REASON_BYTES = 123

/** How long a server may take to answer the opening handshake once connected: the 300 s of Node's HTTP client's headers timeout. */
const OPENING_TIMEOUT_MS = 300_000
/** How long a failed connection's last bytes are waited for: a server that stopped reading never takes them. */
const FAILED_FLUSH_MS = 1000

interface State {
  readyState: 0 | 1 | 2 | 3
  /** The context the socket was made in, which its events are told in. */
  readonly made: object | undefined
  readonly url: URL
  protocol: string
  binaryType: 'blob' | 'arraybuffer'
  bufferedAmount: number
  socket: RequestSocket | null
  request: ClientRequest | null
  /** Set once the connection's end has been decided, so a second cause (an error after a close) is not heard. */
  finished: boolean
  /** Runs while the opening handshake waits for its answer: from the socket's connect to the 101 or the end. */
  openingTimer: ReturnType<typeof setTimeout> | undefined
  closeSent: boolean
  closeReceived: { code: number | undefined, reason: string } | undefined
  /** The fragments of a message whose last frame has not come. */
  fragments: { opcode: number, bytes: Uint8Array<ArrayBuffer>, size: number } | undefined
  /** Sends that wait on a Blob being read, so that data goes out in the order it was sent. */
  queued: number
  tail: Promise<void>
  readonly handlers: Record<EventName, EventHandler>
}

function illegalInvocation (): Error {
  return codedError(TypeError, 'ERR_INVALID_THIS', 'Illegal invocation')
}

const encoder = new TextEncoder()

/** `text` as bytes, cut before the character a close frame's 123-byte reason would split. */
function reasonBytes (text: string): Uint8Array {
  const bytes = encoder.encode(text)
  if (bytes.length <= MAX_REASON_BYTES) return bytes
  let end = MAX_REASON_BYTES
  // A continuation byte (10xxxxxx) is never the first of a character: back up to where the cut character starts.
  while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end--
  return bytes.subarray(0, end)
}

function isBlob (value: unknown): value is Blob {
  return typeof Blob === 'function' && value instanceof Blob
}

/** What `send(data)` puts on the wire: text, or the bytes of a buffer (copied now) or Blob (read later). */
function sendPayload (data: unknown): { opcode: number, bytes: Uint8Array | Blob, size: number } {
  if (isBlob(data)) return { opcode: OPCODE.binary, bytes: data, size: data.size }
  if (data instanceof ArrayBuffer) {
    const bytes = new Uint8Array(data.slice(0))
    return { opcode: OPCODE.binary, bytes, size: bytes.length }
  }
  if (ArrayBuffer.isView(data)) {
    const bytes = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
    return { opcode: OPCODE.binary, bytes, size: bytes.length }
  }
  const bytes = encoder.encode(`${data as string}`)
  return { opcode: OPCODE.text, bytes, size: bytes.length }
}

/** Why a 101 does not open a WebSocket, or undefined, with the subprotocol the server chose. */
function handshakeProblem (res: IncomingMessage, expectedAccept: string, requested: readonly string[]): { problem: string } | { protocol: string } {
  const headers = res.headers
  if (String(headers.upgrade ?? '').toLowerCase() !== 'websocket') return { problem: 'Server did not answer Upgrade: websocket' }
  if (!CONNECTION_UPGRADE.test(String(headers.connection ?? ''))) return { problem: 'Server did not answer Connection: Upgrade' }
  if (headers['sec-websocket-accept'] !== expectedAccept) return { problem: 'Incorrect hash received in Sec-WebSocket-Accept header.' }
  if (headers['sec-websocket-extensions'] !== undefined) return { problem: 'Received Sec-WebSocket-Extensions header, which was not requested.' }
  const chosen = headers['sec-websocket-protocol']
  if (chosen === undefined) return { protocol: '' }
  if (typeof chosen !== 'string' || !requested.includes(chosen)) return { problem: 'Server responded with a Sec-WebSocket-Protocol that was not requested.' }
  return { protocol: chosen }
}

/**
 * The handshake request's headers, as Node's WebSocket writes them: the defaults of a fetch first, then the app's own
 * (so an app's `User-Agent` or `Accept` replaces the default), then the ones the handshake sets and will not give up.
 * One entry per name, whatever its case.
 */
function handshakeHeaders (key: string, protocols: readonly string[], extra: ReadonlyArray<readonly [string, string]>, exact: boolean): Record<string, string> {
  const headers = new Map<string, [string, string]>()
  const put = (name: string, value: string): void => { headers.set(name.toLowerCase(), [name, value]) }
  for (const [name, value] of Object.entries(exact ? {} : {
    Accept: '*/*', 'Accept-Language': '*', 'User-Agent': 'node', Pragma: 'no-cache', 'Cache-Control': 'no-cache', 'Accept-Encoding': 'gzip, deflate'
  })) put(name, value)
  for (const [name, value] of extra) put(name, value)
  for (const [name, value] of Object.entries({
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', 'Sec-Fetch-Mode': 'websocket'
  })) put(name, value)
  if (protocols.length > 0) put('Sec-WebSocket-Protocol', protocols.join(', '))
  return Object.fromEntries(headers.values())
}

/** The WebSocket class of an `http` module whose clients are `requests`. */
export function createWebSocket (requests: WebSocketRequests): typeof globalThis.WebSocket {
  class WebSocket extends EventTarget {
    readonly #s: State
    #pong: ((payload: Uint8Array) => void) | undefined
    #hearer: HandshakeHearer | undefined

    static #stateOf (value: unknown): State {
      if (typeof value !== 'object' || value === null || !(#s in value)) throw illegalInvocation()
      return value.#s
    }

    constructor (url?: unknown, ...rest: unknown[]) {
      super()
      if (arguments.length === 0) throw new TypeError('WebSocket constructor: 1 argument required, but 0 found.')
      const target = parseWebSocketUrl(url)
      const options = readConnectOptions(rest[0])
      this.#s = {
        readyState: CONNECTING, made: frameHere(), url: target, protocol: '', binaryType: 'blob', bufferedAmount: 0, socket: null, request: null,
        finished: false, openingTimer: undefined, closeSent: false, closeReceived: undefined, fragments: undefined, queued: 0,
        tail: Promise.resolve(), handlers: { open: null, error: null, close: null, message: null }
      }
      this.#hearer = (rest[0] as { [HANDSHAKE]?: HandshakeHearer } | null | undefined)?.[HANDSHAKE]
      this.#connect(options.protocols, options.headers)
    }

    get readyState (): number { return WebSocket.#stateOf(this).readyState }
    get url (): string { return WebSocket.#stateOf(this).url.href }
    get protocol (): string { return WebSocket.#stateOf(this).protocol }
    get extensions (): string { WebSocket.#stateOf(this); return '' }
    get bufferedAmount (): number { return WebSocket.#stateOf(this).bufferedAmount }
    get binaryType (): BinaryType { return WebSocket.#stateOf(this).binaryType }
    set binaryType (value: BinaryType) {
      const state = WebSocket.#stateOf(this)
      // Anything but 'arraybuffer' sets 'blob', as Node's setter does: an unknown string, another type, or 'blob' itself.
      state.binaryType = value === 'arraybuffer' ? 'arraybuffer' : 'blob'
    }

    get onopen (): EventHandler { return WebSocket.#stateOf(this).handlers.open }
    set onopen (handler: EventHandler) { this.#setHandler('open', handler) }
    get onerror (): EventHandler { return WebSocket.#stateOf(this).handlers.error }
    set onerror (handler: EventHandler) { this.#setHandler('error', handler) }
    get onclose (): EventHandler { return WebSocket.#stateOf(this).handlers.close }
    set onclose (handler: EventHandler) { this.#setHandler('close', handler) }
    get onmessage (): EventHandler { return WebSocket.#stateOf(this).handlers.message }
    set onmessage (handler: EventHandler) { this.#setHandler('message', handler) }

    get [Symbol.toStringTag] (): string { return 'WebSocket' }

    send (data?: unknown): void {
      const state = WebSocket.#stateOf(this)
      if (arguments.length === 0) throw new TypeError('WebSocket.send: 1 argument required, but 0 found.')
      const payload = sendPayload(data)
      if (state.readyState === CONNECTING) throw new DOMException('Sent before connected.', 'InvalidStateError')
      if (state.readyState !== OPEN) return
      state.bufferedAmount += payload.size
      const release = (): void => { state.bufferedAmount -= payload.size }
      if (isBlob(payload.bytes)) {
        const blob = payload.bytes
        this.#afterQueued(async () => { this.#write(payload.opcode, new Uint8Array(await blob.arrayBuffer()), release) })
      } else if (state.queued > 0) {
        const bytes = payload.bytes
        this.#afterQueued(async () => { this.#write(payload.opcode, bytes, release) })
      } else {
        this.#write(payload.opcode, payload.bytes, release)
      }
    }

    close (code?: number, reason?: string): void {
      const state = WebSocket.#stateOf(this)
      const checked = checkCloseArguments(code, reason)
      if (state.readyState === CLOSING || state.readyState === CLOSED) return
      if (state.readyState === CONNECTING) {
        this.#end('WebSocket was closed before the connection was established', undefined)
        return
      }
      state.readyState = CLOSING
      state.closeSent = true
      this.#sendClose(closePayload(checked.code, checked.reason))
    }

    /** A close frame goes out after the data already sent, even a Blob that is still being read. */
    #sendClose (payload: Uint8Array): void {
      if (this.#s.queued > 0) this.#afterQueued(async () => { this.#write(OPCODE.close, payload) })
      else this.#write(OPCODE.close, payload)
    }

    #setHandler (name: EventName, handler: unknown): void {
      const state = WebSocket.#stateOf(this)
      // As Node's: the handler is a listener of its own, which a new handler removes and replaces at the end of the list.
      const previous = state.handlers[name]
      if (previous !== null) this.removeEventListener(name, previous)
      if (typeof handler === 'function') {
        state.handlers[name] = handler as EventHandler
        this.addEventListener(name, handler as EventListener)
      } else {
        state.handlers[name] = null
      }
    }

    #connect (protocols: readonly string[], extra: ReadonlyArray<readonly [string, string]>): void {
      const state = this.#s
      const secure = state.url.protocol === 'wss:'
      const key = newHandshakeKey()
      const expected = acceptFor(key)
      // Read only when the answer arrives; a connection that never gets that far must not leave a rejection unhandled.
      expected.catch(() => {})
      const headers = handshakeHeaders(key, protocols, extra, this.#hearer?.exact === true)
      let request: ClientRequest
      try {
        // A port of 0 is dialed as written, and refused: the request client reads 0 as "the scheme's port".
        if (state.url.port === '0') throw systemError('ECONNREFUSED', 'connect', { address: state.url.hostname.replace(/^\[|\]$/g, ''), port: 0 })
        request = (secure ? requests.https : requests.http)({
          protocol: secure ? 'https:' : 'http:', hostname: state.url.hostname.replace(/^\[|\]$/g, ''), port: state.url.port === '' ? undefined : Number(state.url.port),
          path: `${state.url.pathname}${state.url.search}`, method: 'GET', headers, agent: false
        })
      } catch (error) {
        process.nextTick(() => { this.#end(`WebSocket connection failed: ${(error as Error).message}`, error) })
        return
      }
      state.request = request
      const sending = this.#hearer?.sending
      request.on('socket', (socket: RequestSocket) => {
        this.#timeOpening(socket)
        if (sending === undefined) return
        // The head is not written before `end()`, so what the hearer gives is still to be set.
        const send = (): void => {
          void sending().then((given) => {
            if (state.finished) return
            if (given === null) { this.#end('WebSocket handshake was not sent', undefined); return }
            const more = readConnectOptions({ headers: given }).headers
            for (const [name, value] of Object.entries(handshakeHeaders(key, protocols, [...extra, ...more], this.#hearer?.exact === true))) request.setHeader(name, value)
            request.end()
          }).catch((error: unknown) => { this.#end(`WebSocket connection failed: ${(error as Error).message}`, error) })
        }
        if ((socket as { pending?: boolean }).pending === false) send()
        else socket.once('connect', send)
      })
      request.on('upgrade', (res: IncomingMessage, socket: RequestSocket, head: Uint8Array) => { this.#upgraded(res, socket, head, expected, protocols) })
      request.on('response', (res: IncomingMessage) => {
        res.resume()
        // A 101 that lacks `Connection: Upgrade` arrives as a response, as under Node: say what it lacked.
        const checked = res.statusCode === 101 ? handshakeProblem(res, '', protocols) : undefined
        const refuse = (): void => { this.#end(checked !== undefined && 'problem' in checked ? checked.problem : `Unexpected server response: ${String(res.statusCode)}`, undefined) }
        if (this.#hearer === undefined) refuse()
        else void this.#hear(res).then(refuse, refuse)
      })
      request.on('error', (error: Error) => { this.#end(`WebSocket connection failed: ${error.message}`, error) })
      if (sending === undefined) request.end()
    }

    /** `res` as the hearer is told it. */
    async #hear (res: IncomingMessage): Promise<Record<string, string> | null> {
      return await (this.#hearer as HandshakeHearer).answered({ statusCode: res.statusCode ?? 0, statusMessage: res.statusMessage ?? '', httpVersion: res.httpVersion ?? '1.1', rawHeaders: res.rawHeaders })
    }

    /** The server has this long, from the socket's connect, to answer the handshake: past it the connection fails. */
    #timeOpening (socket: RequestSocket): void {
      const state = this.#s
      const start = (): void => {
        if (state.finished || state.openingTimer !== undefined) return
        state.openingTimer = setTimeout(() => { this.#end(`WebSocket opening handshake was not answered in ${OPENING_TIMEOUT_MS / 1000} s`, undefined) }, OPENING_TIMEOUT_MS)
      }
      if ((socket as { pending?: boolean }).pending === false) start()
      else socket.once('connect', start)
    }

    /** The 101 arrived: the socket is the app's no longer, and frames start once the answer has been checked. */
    #upgraded (res: IncomingMessage, socket: RequestSocket, head: Uint8Array, expected: Promise<string>, requested: readonly string[]): void {
      const state = this.#s
      state.socket = socket
      this.#stopOpeningTimer()
      const early: Uint8Array[] = [head]
      this.#pong = pongSender(socket, (payload) => { this.#write(OPCODE.pong, payload) })
      const parser = new FrameParser((frame) => { this.#onFrame(frame) })
      // Nothing may escape this listener: a throw out of it would reach the app as an uncaught error and leave the socket
      // open with a parser that reads no more. What breaks the protocol is answered with its own close code, a message
      // that cannot be held (RangeError) with 1009, and anything else with 1011.
      const receive = (chunk: Uint8Array): void => {
        if (state.finished) return
        try {
          parser.push(chunk)
        } catch (error) {
          if (error instanceof ProtocolError) this.#fail(error.message, error.closeCode)
          else this.#fail(`WebSocket receive failed: ${(error as Error).message}`, error instanceof RangeError ? 1009 : 1011, error)
        }
      }
      let opened = false
      socket.on('data', (chunk: Uint8Array) => { if (opened) receive(chunk); else early.push(chunk) })
      // After both close frames the connection is over either way, and ends as a closed one.
      socket.on('error', (error: Error) => {
        if (state.closeReceived !== undefined && state.closeSent) this.#ended()
        else this.#end(`WebSocket connection failed: ${error.message}`, error)
      })
      socket.on('end', () => { this.#ended() })
      socket.on('close', () => { this.#ended() })
      const checked = this.#hearer === undefined ? expected.then((accept) => ({ accept, answer: res })) : Promise.all([expected, this.#hear(res)]).then(([accept, headers]) => ({ accept, answer: headers === null ? null : { headers } as unknown as IncomingMessage }))
      void checked.then(({ accept, answer }) => {
        if (state.finished) return
        if (answer === null) { this.#end('WebSocket handshake was refused', undefined); return }
        const verdict = handshakeProblem(answer, accept, requested)
        if ('problem' in verdict) { this.#end(verdict.problem, undefined); return }
        state.protocol = verdict.protocol
        state.readyState = OPEN
        this.#tell(new Event('open'))
        opened = true
        for (const chunk of early.splice(0)) receive(chunk)
      }, (error: unknown) => { this.#end(`WebSocket connection failed: ${(error as Error).message}`, error) })
    }

    #write (opcode: number, bytes: Uint8Array, done?: () => void): void {
      const state = this.#s
      const socket = state.socket
      if (socket === null || socket.destroyed || state.finished) { done?.(); return }
      socket.write(encodeFrame(opcode, bytes), () => { done?.() })
    }

    /** Runs `step` after every send queued before it, one at a time. */
    #afterQueued (step: () => Promise<void>): void {
      const state = this.#s
      state.queued++
      state.tail = state.tail.then(step).catch((error: unknown) => { this.#end(`WebSocket send failed: ${(error as Error).message}`, error) }).finally(() => { state.queued-- })
    }

    #onFrame (frame: Frame): void {
      const state = this.#s
      switch (frame.opcode) {
        case OPCODE.text:
        case OPCODE.binary:
          if (state.fragments !== undefined) throw new ProtocolError(1002, 'Expected continuation frame')
          if (frame.fin) this.#deliver(frame.opcode, frame.payload)
          else state.fragments = { opcode: frame.opcode, bytes: frame.payload, size: frame.payload.length }
          return
        case OPCODE.continuation: {
          const pending = state.fragments
          if (pending === undefined) throw new ProtocolError(1002, 'Unexpected continuation frame')
          const size = pending.size + frame.payload.length
          if (size > MAX_FRAME_PAYLOAD) throw new ProtocolError(1009, 'Received payload is too large.')
          // Gathered, not listed: fragments that are empty or tiny would each cost more than they carry.
          pending.bytes = appended(pending.bytes, pending.size, frame.payload, MAX_FRAME_PAYLOAD)
          pending.size = size
          if (!frame.fin) return
          state.fragments = undefined
          this.#deliver(pending.opcode, pending.bytes.length === size ? pending.bytes : pending.bytes.slice(0, size))
          return
        }
        case OPCODE.ping:
          if (state.readyState === OPEN) this.#pong?.(frame.payload)
          return
        case OPCODE.pong:
          return
        default:
          this.#closeFrame(frame)
      }
    }

    #deliver (opcode: number, bytes: Uint8Array<ArrayBuffer>): void {
      const state = this.#s
      const data = opcode === OPCODE.text
        ? decodeUtf8(bytes, 'Received invalid UTF-8 in text frame.')
        : state.binaryType === 'blob' ? new Blob([bytes]) : bytes.buffer
      if (state.readyState !== OPEN) return
      this.#tell(new MessageEvent('message', { data, origin: state.url.origin, lastEventId: '', source: null, ports: [] }))
    }

    /** The server's close frame: answered with its own code, and the connection is over when the server closes it. */
    #closeFrame (frame: Frame): void {
      const state = this.#s
      state.closeReceived = parseClosePayload(frame.payload)
      if (state.readyState === OPEN) {
        state.readyState = CLOSING
        state.closeSent = true
        this.#sendClose(closePayload(state.closeReceived.code))
      }
    }

    /** The socket ended: cleanly when both close frames went by, and as a failure otherwise. */
    #ended (): void {
      const state = this.#s
      if (state.finished) return
      const received = state.closeReceived
      if (received === undefined || !state.closeSent) { this.#end('WebSocket connection closed without a closing handshake', undefined); return }
      state.finished = true
      state.socket?.destroy()
      state.readyState = CLOSED
      this.#tell(new CloseEvent('close', { wasClean: true, code: received.code ?? NO_STATUS_RECEIVED, reason: received.reason }))
    }

    /** The server broke the protocol: it is told so with a close frame, and the connection fails. */
    #fail (reason: string, code: number, cause?: unknown): void {
      const state = this.#s
      if (state.finished) return
      if (state.socket !== null && !state.closeSent) {
        state.closeSent = true
        this.#write(OPCODE.close, closePayload(code, reasonBytes(reason)))
      }
      this.#end(reason, cause)
    }

    #tell (event: Event): void {
      inFrame(this.#s.made, () => { this.dispatchEvent(event) })
    }

    #stopOpeningTimer (): void {
      const state = this.#s
      if (state.openingTimer !== undefined) clearTimeout(state.openingTimer)
      state.openingTimer = undefined
    }

    /** Ends the connection without a closing handshake: `error`, then `close` with 1006, in a task of their own. */
    #end (reason: string, cause: unknown): void {
      const state = this.#s
      if (state.finished) return
      state.finished = true
      this.#stopOpeningTimer()
      state.readyState = CLOSING
      state.request?.destroy()
      const socket = state.socket
      if (socket !== null) {
        // A socket's late error has no listener once the connection is over; it is heard and dropped.
        socket.on('error', () => {})
        // A stream that failed is destroyed before it says so: there is nothing left to end, and the app is still told.
        if (!socket.destroyed) {
          const cut = setTimeout(() => { socket.destroy() }, FAILED_FLUSH_MS)
          socket.once('close', () => { clearTimeout(cut) })
          socket.end(() => { socket.destroy() })
        }
      }
      process.nextTick(() => {
        state.readyState = CLOSED
        const error = new TypeError(reason, cause === undefined ? undefined : { cause })
        this.#tell(new ErrorEvent('error', { error, message: '' }))
        this.#tell(new CloseEvent('close', { wasClean: false, code: ABNORMAL_CLOSURE, reason: '' }))
      })
    }
  }

  // The state names are constants of the class and of every instance, and read-only, as Node's are. The prototype goes
  // through a local name because scripts/check-page-globals.mjs reads a call whose target is a plain identifier.
  const prototype = WebSocket.prototype
  Object.defineProperty(WebSocket, 'CONNECTING', { value: CONNECTING, enumerable: true })
  Object.defineProperty(WebSocket, 'OPEN', { value: OPEN, enumerable: true })
  Object.defineProperty(WebSocket, 'CLOSING', { value: CLOSING, enumerable: true })
  Object.defineProperty(WebSocket, 'CLOSED', { value: CLOSED, enumerable: true })
  Object.defineProperty(prototype, 'CONNECTING', { value: CONNECTING, enumerable: true })
  Object.defineProperty(prototype, 'OPEN', { value: OPEN, enumerable: true })
  Object.defineProperty(prototype, 'CLOSING', { value: CLOSING, enumerable: true })
  Object.defineProperty(prototype, 'CLOSED', { value: CLOSED, enumerable: true })

  return WebSocket as unknown as typeof globalThis.WebSocket
}
