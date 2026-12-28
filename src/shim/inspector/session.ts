// `inspector.Session`: Node's class over the page's back-end (backend.ts). The messages are Node's own, as JSON text
// that goes in and out, and a reply reaches its callback during `post`, as Node's does.

import { EventEmitter } from 'events'
import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { isMainThread } from '../polyfills/worker-threads.js'
import { attach, detach, dispatch, type Connection } from './backend.js'

type PostCallback = (error: Error | null, result?: unknown) => void

interface Message {
  readonly id?: number
  readonly method?: string
  readonly params?: unknown
  readonly result?: unknown
  readonly error?: { readonly code: number, readonly message: string }
}

function alreadyConnected (): Error & { code: string } {
  return codedError(Error, 'ERR_INSPECTOR_ALREADY_CONNECTED', 'The inspector session is already connected')
}

export class Session extends EventEmitter {
  #connection: Connection | null = null
  #nextId = 1
  readonly #messageCallbacks = new Map<number, PostCallback>()

  /** Connects the session to the inspector back-end. */
  connect (): void {
    if (this.#connection !== null) throw alreadyConnected()
    this.#connection = this.#open()
  }

  /** A worker's session on the main thread's inspector; the main thread has none to reach. */
  connectToMainThread (): void {
    if (isMainThread) throw codedError(Error, 'ERR_INSPECTOR_NOT_WORKER', 'Current thread is not a worker')
    if (this.#connection !== null) throw alreadyConnected()
    throw refuseShim('inspector.Session#connectToMainThread', 'not-applicable', 'a worker has no way to reach the page\'s inspector: a page has no DevTools protocol to connect to')
  }

  #open (): Connection {
    const connection: Connection = {
      // What a closed connection still has to say is dropped: message ids start over with the next one.
      answer: (id, result, error) => { if (this.#connection === connection) this.#onMessage(JSON.stringify(error === undefined ? { id, result } : { id, error: { code: error.protocolCode, message: error.message } })) },
      notify: (method, params) => { if (this.#connection === connection) this.#onMessage(JSON.stringify({ method, params })) },
      runtime: false,
      network: false
    }
    attach(connection)
    return connection
  }

  #onMessage (text: string): void {
    const parsed = JSON.parse(text) as Message
    try {
      if (parsed.id !== undefined && parsed.id !== 0) {
        const callback = this.#messageCallbacks.get(parsed.id)
        this.#messageCallbacks.delete(parsed.id)
        if (callback !== undefined) {
          if (parsed.error !== undefined) {
            callback(codedError(Error, 'ERR_INSPECTOR_COMMAND', `Inspector error ${parsed.error.code}: ${parsed.error.message}`))
            return
          }
          callback(null, parsed.result)
        }
      } else {
        this.emit(parsed.method as string, parsed)
        this.emit('inspectorNotification', parsed)
      }
    } catch (error) {
      globalThis.process.emitWarning(error as Error)
    }
  }

  /** Posts a message to the inspector back-end. */
  post (method: string, params?: Record<string, unknown> | null | PostCallback, callback?: PostCallback): void {
    if (typeof method !== 'string') throw invalidArgType('method', 'of type string', method)
    if (!callback && typeof params === 'function') {
      callback = params
      params = null
    }
    if (params && (typeof params !== 'object' || Array.isArray(params))) throw invalidArgType('params', 'of type object', params)
    if (callback && typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
    if (this.#connection === null) throw codedError(Error, 'ERR_INSPECTOR_NOT_CONNECTED', 'Session is not connected')
    const id = this.#nextId++
    if (callback) this.#messageCallbacks.set(id, callback)
    const message = JSON.parse(JSON.stringify({ id, method, ...(params ? { params } : {}) })) as { params?: Record<string, unknown> }
    dispatch(this.#connection, id, method, message.params)
  }

  /** Closes the session; each callback still waiting is called with an error. */
  disconnect (): void {
    if (this.#connection === null) return
    detach(this.#connection)
    this.#connection = null
    const remaining = [...this.#messageCallbacks.values()]
    this.#messageCallbacks.clear()
    this.#nextId = 1
    for (const callback of remaining) globalThis.process.nextTick(callback, codedError(Error, 'ERR_INSPECTOR_CLOSED', 'Session was closed'))
  }
}


// The name Node's class has: a bundler renames a binding that collides with another module's (`Session2`) and a minifier
// renames every one, but neither touches the value of a property.
Object.defineProperty(Session, 'name', { value: 'Session', configurable: true })
