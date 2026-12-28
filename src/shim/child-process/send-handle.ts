// One end of an IPC channel's `send(message, handle)`: Node's `NODE_HANDLE` message and its acknowledgement. A handle
// stays where it is and the other end gets a `net.Socket`, `net.Server` or `dgram.Socket` over it (passed-*.ts). Until
// the other end acknowledges a handle, later messages wait, and `send` answers false once more than one does, as Node's.

import { receivedText } from '../arg-errors.js'
import { kHandleType, type HandleType } from '../net/passable.js'
import type { Socket as DatagramSocket } from '../net/dgram-socket.js'
import type { Server } from '../net/server.js'
import type { Socket } from '../net/socket.js'
import { codedError } from '../node-errors.js'
import { queueFromEventLoop } from '../uncaught.js'
import { carryDatagram, receiveDatagram, type PassedDatagram } from './passed-dgram.js'
import { carryServer, receiveServer, type PassedServer } from './passed-server.js'
import { carrySocket, receiveSocket, type Held, type PassedSocket } from './passed-socket.js'

const HANDLE = 'NODE_HANDLE'
const ACK = 'NODE_HANDLE_ACK'
const CLOSED = 'NODE_ORIVON_HANDLE_CLOSED'

export type SendCallback = (error: Error | null) => void

interface HandleMessage {
  readonly cmd: typeof HANDLE
  readonly msg: unknown
  readonly type: HandleType
  readonly passed: PassedSocket | PassedServer | PassedDatagram
}

export interface SendArguments {
  readonly handle: unknown
  readonly keepOpen: boolean
  readonly callback: SendCallback | undefined
}

/** `send`'s arguments after the message, told apart and refused as Node's. */
export function sendArguments (message: unknown, handle: unknown, options: unknown, callback: unknown): SendArguments {
  if (typeof handle === 'function') { callback = handle; handle = undefined; options = undefined } else if (typeof options === 'function') { callback = options; options = undefined } else if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options" argument must be of type object. ${receivedText(options)}`)
  }
  if (message === undefined) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "message" argument must be specified')
  if (message !== null && !['string', 'object', 'number', 'boolean'].includes(typeof message)) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "message" argument must be one of type string, object, number, or boolean. ${receivedText(message)}`)
  }
  if (handle !== undefined && handle !== null && handle !== false && handle !== 0 && handle !== '' &&
    (handle as { [kHandleType]?: HandleType })[kHandleType] === undefined) {
    throw codedError(TypeError, 'ERR_INVALID_HANDLE_TYPE', 'This handle type cannot be sent')
  }
  return { handle: handle || undefined, keepOpen: (options as { keepOpen?: unknown } | undefined)?.keepOpen === true, callback: typeof callback === 'function' ? callback as SendCallback : undefined }
}

interface Waiting { readonly message: unknown, readonly sent: SendArguments }

export class HandleChannel {
  readonly #post: (message: unknown) => void
  readonly #postOwn: (message: unknown) => void
  readonly #held = new Map<string, Held>()
  /** Messages waiting for the acknowledgement of a handle; null when none is owed. */
  #queue: Waiting[] | null = null

  /** `post` carries the app's messages and `postOwn` this protocol's, which only reach `receive`. */
  constructor (post: (message: unknown) => void, postOwn: (message: unknown) => void) {
    this.#post = post
    this.#postOwn = postOwn
  }

  /** `message` is already serialized. */
  send (message: unknown, sent: SendArguments): boolean {
    if (this.#queue !== null) {
      this.#queue.push({ message, sent })
      return this.#queue.length === 1
    }
    this.#write(message, sent)
    return true
  }

  #write (message: unknown, sent: SendArguments): void {
    const carried = sent.handle === undefined ? undefined : this.#carry(sent.handle, sent.keepOpen)
    if (carried === undefined) this.#post(message)
    else {
      this.#queue = []
      this.#postOwn({ cmd: HANDLE, msg: message, type: carried.type, passed: carried.passed } satisfies HandleMessage)
    }
    const { callback } = sent
    if (callback !== undefined) queueFromEventLoop(() => { callback(null) })
  }

  /** Sends what waits for an acknowledgement at once: the channel is about to close. */
  flush (): void {
    const queue = this.#queue ?? []
    this.#queue = null
    for (const waiting of queue) { this.#write(waiting.message, waiting.sent); this.#queue = null }
  }

  /** `undefined` for a handle with nothing behind it (closed, not yet listening, sent before): the message goes alone. */
  #carry (handle: unknown, keepOpen: boolean): { type: HandleType, passed: HandleMessage['passed'] } | undefined {
    const type = (handle as { [kHandleType]: HandleType })[kHandleType]
    let carried: { passed: HandleMessage['passed'], held: Held } | undefined
    if (type === 'net.Socket') {
      const socket = handle as Socket
      if (!socket.destroyed && (socket as unknown as { handle: unknown }).handle !== null && socket.remotePort !== undefined) {
        let id = ''
        carried = carrySocket(socket, keepOpen, () => { this.#held.delete(id) })
        id = carried.held.id
      }
    } else if (type === 'net.Server') {
      const server = handle as Server
      if (server.listening && typeof server.address() === 'object') carried = carryServer(server)
    } else if ((handle as { handle?: unknown }).handle !== null) carried = carryDatagram(handle as DatagramSocket)
    if (carried === undefined) return undefined
    this.#held.set(carried.held.id, carried.held)
    return { type, passed: carried.passed }
  }

  /** Takes a message of this protocol and calls `deliver` with what the app is to get; false for any other message. */
  receive (message: unknown, deliver: (message: unknown, handle: unknown) => void): boolean {
    const cmd = (message as { cmd?: unknown } | null | undefined)?.cmd
    if (cmd === ACK) {
      const queue = this.#queue ?? []
      this.#queue = null
      for (const waiting of queue) this.send(waiting.message, waiting.sent)
      return true
    }
    if (cmd === CLOSED) {
      this.#held.get((message as { id: string }).id)?.released?.()
      return true
    }
    if (cmd !== HANDLE) return false
    const { msg, type, passed } = message as HandleMessage
    this.#postOwn({ cmd: ACK })
    let handle: unknown
    let held: Held
    if (type === 'net.Socket') {
      const made = receiveSocket(passed as PassedSocket, () => { this.#held.delete(passed.channel); this.#postOwn({ cmd: CLOSED, id: passed.channel }) })
      handle = made.socket
      held = made.held
    } else if (type === 'net.Server') {
      const made = receiveServer(passed as PassedServer)
      handle = made.server
      held = made.held
    } else {
      const made = receiveDatagram(passed as PassedDatagram)
      handle = made.socket
      held = made.held
    }
    this.#held.set(held.id, held)
    deliver(msg, handle)
    return true
  }

  /** The process at the other end is over. Its bytes already on their way are let through first. */
  peerGone (): void {
    if (this.#held.size === 0) return
    const held = [...this.#held.values()]
    this.#held.clear()
    setTimeout(() => { for (const one of held) one.peerGone() }, 50)
  }
}
