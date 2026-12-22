// `readline/promises`: `Interface`, whose `question` answers with a promise, `Readline`, which keeps cursor and clearing writes
// until it is committed, and `createInterface`. Node 24.11.1's `readline/promises` and `internal/readline/promises`, with its
// validators and errors from events-validate.ts. The check that a stream can still be written to is Node's own `isWritable`,
// written here over the same symbols `readable-stream` and Node's streams share, so it does not depend on the page's `stream`.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

/* eslint-disable @typescript-eslint/no-explicit-any -- a stream is whatever object has the members Node calls on it */

import { addAbortListener } from './events-abort.js'
import { AbortError, invalidArgType, validateAbortSignal, validateBoolean, validateInteger } from './events-validate.js'
import { BaseInterface, kQuestion, kQuestionCancel, kQuestionReject } from './readline-interface.js'
import { CSI } from './readline-utils.js'
import { pinNames } from '../pin-names.js'

const {
  kClearToLineBeginning,
  kClearToLineEnd,
  kClearLine,
  kClearScreenDown
} = CSI

const kEmptyObject: { signal?: AbortSignal } = Object.freeze(Object.create(null) as object)

// We need to use Symbol.for to make these globally available
// for interoperability with readable-stream, i.e. readable-stream
// and node core needs to be able to read/write private state
// from each other for proper interoperability.
const kIsDestroyed = Symbol.for('nodejs.stream.destroyed')
const kIsWritable = Symbol.for('nodejs.stream.writable')

function isNodeStream (obj: any): boolean {
  return Boolean(
    obj &&
    (
      obj._readableState ||
      obj._writableState ||
      (typeof obj.write === 'function' && typeof obj.on === 'function') ||
      (typeof obj.pipe === 'function' && typeof obj.on === 'function')
    )
  )
}

function isWritableNodeStream (obj: any): boolean {
  return Boolean(
    obj &&
    typeof obj.write === 'function' &&
    typeof obj.on === 'function' &&
    (!obj._readableState || obj._writableState?.writable !== false) // Duplex
  )
}

function isDestroyed (stream: any): boolean | null {
  if (!isNodeStream(stream)) return null
  const wState = stream._writableState
  const rState = stream._readableState
  const state = wState || rState
  return Boolean(stream.destroyed || stream[kIsDestroyed] || state?.destroyed)
}

// Have been end():d.
function isWritableEnded (stream: any): boolean | null {
  if (!isWritableNodeStream(stream)) return null
  if (stream.writableEnded === true) return true
  const wState = stream._writableState
  if (wState?.errored) return false
  if (typeof wState?.ended !== 'boolean') return null
  return wState.ended as boolean
}

/** Node's `stream.isWritable`: whether the stream can still be written to, `null` for what has no `writable` flag. */
function isWritable (stream: any): boolean | null {
  if (stream && stream[kIsWritable] != null) return stream[kIsWritable] as boolean
  if (typeof stream?.writable !== 'boolean') return null
  if (isDestroyed(stream)) return false
  return isWritableNodeStream(stream) &&
    stream.writable &&
    !isWritableEnded(stream)
}

export class Readline {
  #autoCommit = false
  #stream: any
  #todo: string[] = []

  constructor (stream: any, options: { autoCommit?: boolean | null } | undefined = undefined) {
    if (!isWritable(stream)) { throw invalidArgType('stream', 'Writable', stream) }
    this.#stream = stream
    if (options?.autoCommit != null) {
      validateBoolean(options.autoCommit, 'options.autoCommit')
      this.#autoCommit = options.autoCommit
    }
  }

  /**
   * Moves the cursor to the x and y coordinate on the given stream.
   * @param {integer} x
   * @param {integer} [y]
   * @returns {Readline} this
   */
  cursorTo (x: number, y: number | undefined = undefined): this {
    validateInteger(x, 'x')
    if (y != null) validateInteger(y, 'y')

    const data = y == null ? CSI`${x + 1}G` : CSI`${y + 1};${x + 1}H`
    if (this.#autoCommit) process.nextTick(() => this.#stream.write(data))
    else this.#todo.push(data)

    return this
  }

  /**
   * Moves the cursor relative to its current location.
   * @param {integer} dx
   * @param {integer} dy
   * @returns {Readline} this
   */
  moveCursor (dx: number, dy: number): this {
    if (dx || dy) {
      validateInteger(dx, 'dx')
      validateInteger(dy, 'dy')

      let data = ''

      if (dx < 0) {
        data += CSI`${-dx}D`
      } else if (dx > 0) {
        data += CSI`${dx}C`
      }

      if (dy < 0) {
        data += CSI`${-dy}A`
      } else if (dy > 0) {
        data += CSI`${dy}B`
      }
      if (this.#autoCommit) process.nextTick(() => this.#stream.write(data))
      else this.#todo.push(data)
    }
    return this
  }

  /**
   * Clears the current line the cursor is on.
   * @param {-1|0|1} dir Direction to clear:
   *   -1 for left of the cursor
   *   +1 for right of the cursor
   *   0 for the entire line
   * @returns {Readline} this
   */
  clearLine (dir: -1 | 0 | 1): this {
    validateInteger(dir, 'dir', -1, 1)

    const data =
      dir < 0
        ? kClearToLineBeginning
        : dir > 0
          ? kClearToLineEnd
          : kClearLine
    if (this.#autoCommit) process.nextTick(() => this.#stream.write(data))
    else this.#todo.push(data)
    return this
  }

  /**
   * Clears the screen from the current position of the cursor down.
   * @returns {Readline} this
   */
  clearScreenDown (): this {
    if (this.#autoCommit) {
      process.nextTick(() => this.#stream.write(kClearScreenDown))
    } else {
      this.#todo.push(kClearScreenDown)
    }
    return this
  }

  /**
   * Sends all the pending actions to the associated `stream` and clears the
   * internal list of pending actions.
   * @returns {Promise<void>} Resolves when all pending actions have been
   *   flushed to the associated `stream`.
   */
  commit (): Promise<void> {
    return new Promise((resolve) => {
      this.#stream.write(this.#todo.join(''), resolve)
      this.#todo = []
    })
  }

  /**
   * Clears the internal list of pending actions without sending it to the
   * associated `stream`.
   * @returns {Readline} this
   */
  rollback (): this {
    this.#todo = []
    return this
  }
}

export class Interface extends BaseInterface {
  question (query: string, options: { signal?: AbortSignal } = kEmptyObject): Promise<string> {
    return new Promise((resolve, reject) => {
      let cb = resolve as (answer: string) => void

      if (options?.signal) {
        validateAbortSignal(options.signal, 'options.signal')
        if (options.signal.aborted) {
          return reject(
            new AbortError(undefined, { cause: options.signal.reason }))
        }

        const onAbort = (): void => {
          this[kQuestionCancel]()
          reject(new AbortError(undefined, { cause: options.signal?.reason }))
        }
        const disposable = addAbortListener(options.signal, onAbort)

        cb = (answer) => {
          disposable[Symbol.dispose]()
          resolve(answer)
        }
      }

      this[kQuestionReject] = reject

      this[kQuestion](query, cb)
    })
  }
}

export function createInterface (input?: any, output?: any, completer?: any, terminal?: any): Interface {
  return new Interface(input, output, completer, terminal)
}

// `readline-interface.ts` has an `Interface` and a `createInterface` of its own: bundled into one file, one of each pair is
// renamed (`Interface2`), so both are named as Node names them, whatever a bundler calls the bindings.
Object.defineProperty(Interface, 'name', { __proto__: null, value: 'Interface', configurable: true } as PropertyDescriptor)
Object.defineProperty(createInterface, 'name', { __proto__: null, value: 'createInterface', configurable: true } as PropertyDescriptor)

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ Interface, Readline, createInterface }, {
  Readline: 'Readline'
})
