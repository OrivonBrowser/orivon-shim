// `events.on(emitter, name, options)`: an async iterator over the arguments of each emit of `name`, for an
// EventEmitter or a platform EventTarget. It follows Node's lib/events.js: events that arrive before a `next()` queue up
// (and pause a stream-like emitter past `highWaterMark`), `'error'` rejects the next read once, `close` events and an
// aborted `signal` end the iteration.

import { addAbortListener } from './events-abort.js'
import { AbortError, invalidArgType, validateAbortSignal, validateInteger, validateObject } from './events-validate.js'

/**
 * The option Node's own callers (`readline.Interface`'s line iterator) set to take the first argument of each emit as the
 * value, where an app's call gets the array of every argument. It is a symbol, so no option an app spells can set it.
 */
export const kFirstEventParam = Symbol('kFirstEventParam')

/** What `on` reads off its options. The two spellings of each watermark are both Node's. */
export interface OnOptions {
  signal?: AbortSignal | undefined
  close?: readonly (string | symbol)[] | undefined
  highWaterMark?: number | null | undefined
  highWatermark?: number | null | undefined
  lowWaterMark?: number | null | undefined
  lowWatermark?: number | null | undefined
  [kFirstEventParam]?: boolean | undefined
}

type Listener = (...args: unknown[]) => void

/** A target that can take and drop listeners, whichever of the two families it comes from. */
interface Listenable {
  on?: (name: string | symbol, listener: Listener) => unknown
  addEventListener?: (name: string, listener: Listener) => void
  removeListener?: (name: string | symbol, listener: Listener) => unknown
  removeEventListener?: (name: string, listener: Listener) => void
  pause?: () => void
  resume?: () => void
}

interface Waiting { resolve: (result: IteratorResult<unknown, undefined>) => void, reject: (error: unknown) => void }

const AsyncIteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf(async function * () {}).prototype) as object
/** Where Node keeps the numbers a stream-like consumer reads off the iterator. */
const kWatermarkData = Symbol.for('nodejs.watermarkData')

/** A first-in first-out queue whose `shift` does not move what is left. */
class Queue<T> {
  #items: T[] = []
  #head = 0

  isEmpty (): boolean { return this.#head === this.#items.length }

  push (item: T): void { this.#items.push(item) }

  shift (): T {
    const item = this.#items[this.#head] as T
    this.#items[this.#head++] = undefined as T
    if (this.#head > 1024 && this.#head * 2 > this.#items.length) {
      this.#items = this.#items.slice(this.#head)
      this.#head = 0
    }
    return item
  }
}

function addListener (emitter: Listenable, name: string | symbol, listener: Listener): void {
  if (typeof emitter.on === 'function') emitter.on(name, listener)
  else if (typeof emitter.addEventListener === 'function') emitter.addEventListener(name as string, listener)
  else throw invalidArgType('emitter', 'EventEmitter', emitter)
}

function removeListener (emitter: Listenable, name: string | symbol, listener: Listener): void {
  if (typeof emitter.removeListener === 'function') emitter.removeListener(name, listener)
  else if (typeof emitter.removeEventListener === 'function') emitter.removeEventListener(name as string, listener)
  else throw invalidArgType('emitter', 'EventEmitter', emitter)
}

/** Returns an `AsyncIterator` that iterates `event` events. */
export function on (emitter: Listenable, event: string | symbol, options: OnOptions = {}): AsyncIterableIterator<unknown[]> {
  validateObject(options as unknown, 'options')
  const signal = options.signal
  validateAbortSignal(signal, 'options.signal')
  if (signal?.aborted === true) throw new AbortError(undefined, { cause: signal.reason })
  const highWatermark = options.highWaterMark ?? options.highWatermark ?? Number.MAX_SAFE_INTEGER
  validateInteger(highWatermark, 'options.highWaterMark', 1)
  const lowWatermark = options.lowWaterMark ?? options.lowWatermark ?? 1
  validateInteger(lowWatermark, 'options.lowWaterMark', 1)

  const unconsumedEvents = new Queue<unknown>()
  const unconsumedPromises = new Queue<Waiting>()
  let paused = false
  let error: unknown = null
  let finished = false
  let size = 0

  const iterator = Object.setPrototypeOf({
    next () {
      // First, every unread event.
      if (size > 0) {
        const value = unconsumedEvents.shift()
        size--
        if (paused && size < lowWatermark) {
          ;(emitter as Required<Pick<Listenable, 'resume'>>).resume()
          paused = false
        }
        return Promise.resolve({ value, done: false })
      }

      // Then the error, once: after an 'error' nothing is listened to. As in Node, a falsy error is no error.
      if (error as boolean) {
        const rejected = Promise.reject(error)
        error = null
        return rejected
      }

      // A finished iterator answers done.
      if (finished) return closeHandler()

      // Else wait for the next event.
      return new Promise((resolve, reject) => { unconsumedPromises.push({ resolve, reject }) })
    },

    return () {
      return closeHandler()
    },

    throw (err: unknown) {
      if (!(err instanceof Error)) throw invalidArgType('EventEmitter.AsyncIterator', 'Error', err)
      errorHandler(err)
    },

    [Symbol.asyncIterator] () {
      return this
    },

    [kWatermarkData]: {
      /** The current queue size. */
      get size () { return size },
      /** The emitter is resumed every time the size is below this. */
      get low () { return lowWatermark },
      /** The emitter is paused every time the size is above this. */
      get high () { return highWatermark },
      /** Whether the watermark controller has paused the emitter. */
      get isPaused () { return paused }
    }
  }, AsyncIteratorPrototype) as AsyncIterableIterator<unknown[]>

  const attached: Array<[string | symbol, Listener]> = []
  const attach = (name: string | symbol, listener: Listener): void => {
    addListener(emitter, name, listener)
    attached.push([name, listener])
  }
  attach(event, options[kFirstEventParam] === true ? (value) => { eventHandler(value) } : (...args) => { eventHandler(args) })
  if (event !== 'error' && typeof emitter.on === 'function') attach('error', errorHandler)
  const closeEvents = options.close
  if (closeEvents !== undefined && closeEvents !== null && closeEvents.length > 0) {
    for (let i = 0; i < closeEvents.length; i++) attach(closeEvents[i] as string | symbol, closeHandler)
  }

  const abortListenerDisposable = signal === undefined ? null : addAbortListener(signal, abortListener)

  return iterator

  function abortListener (): void {
    errorHandler(new AbortError(undefined, { cause: signal?.reason }))
  }

  function eventHandler (value: unknown): void {
    if (unconsumedPromises.isEmpty()) {
      size++
      if (!paused && size > highWatermark) {
        paused = true
        ;(emitter as Required<Pick<Listenable, 'pause'>>).pause()
      }
      unconsumedEvents.push(value)
    } else {
      unconsumedPromises.shift().resolve({ value, done: false })
    }
  }

  function errorHandler (err: unknown): void {
    if (unconsumedPromises.isEmpty()) error = err
    else unconsumedPromises.shift().reject(err)
    closeHandler()
  }

  function closeHandler (): Promise<IteratorResult<unknown, undefined>> {
    abortListenerDisposable?.[Symbol.dispose]()
    while (attached.length > 0) {
      const [name, listener] = attached.pop() as [string | symbol, Listener]
      removeListener(emitter, name, listener)
    }
    finished = true
    const doneResult: IteratorResult<unknown, undefined> = { value: undefined, done: true }
    while (!unconsumedPromises.isEmpty()) unconsumedPromises.shift().resolve(doneResult)
    return Promise.resolve(doneResult)
  }
}
