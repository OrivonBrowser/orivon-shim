// `readline.emitKeypressEvents`: makes a readable stream emit `keypress` events by decoding what it reads as UTF-8 and
// feeding each character to the key reader of readline-utils.ts, which a lone escape character waits on for a timeout.
// Node 24.11.1's `internal/readline/emitKeypressEvents`.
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

import { StringDecoder } from './string-decoder.js'
import { clearTimeout, setTimeout } from './timers.js'
import { charLengthAt, CSI, emitKeys, type KeypressTarget } from './readline-utils.js'
import { kSawKeyPress } from './readline-symbols.js'

const { kEscape } = CSI

const KEYPRESS_DECODER = Symbol('keypress-decoder')
const ESCAPE_DECODER = Symbol('escape-decoder')

// GNU readline library - keyseq-timeout is 500ms (default)
const ESCAPE_CODE_TIMEOUT = 500

/** A readable stream, as this function uses one. */
export interface KeypressStream extends KeypressTarget {
  listenerCount: (event: string) => number
  on: (event: string, listener: (...args: any[]) => void) => unknown
  removeListener: (event: string, listener: (...args: any[]) => void) => unknown
  [KEYPRESS_DECODER]?: StringDecoder
  [ESCAPE_DECODER]?: Generator<undefined, void, string>
}

/** What the function reads of the interface it feeds. */
export interface KeypressInterface {
  escapeCodeTimeout?: number
  isCompletionEnabled?: boolean
  [kSawKeyPress]?: boolean
}

/** Accepts a readable stream instance and makes it emit "keypress" events. */
export function emitKeypressEvents (stream: KeypressStream, iface: KeypressInterface = {}): void {
  if (stream[KEYPRESS_DECODER] !== undefined) return

  const decoder = new StringDecoder('utf8')
  stream[KEYPRESS_DECODER] = decoder

  stream[ESCAPE_DECODER] = emitKeys(stream)
  stream[ESCAPE_DECODER].next()

  const triggerEscape = (): void => { (stream[ESCAPE_DECODER] as Generator<undefined, void, string>).next('') }
  const { escapeCodeTimeout = ESCAPE_CODE_TIMEOUT } = iface
  let timeoutId: ReturnType<typeof setTimeout> | undefined

  function onData (input: Uint8Array | string): void {
    if (stream.listenerCount('keypress') > 0) {
      const string = (stream[KEYPRESS_DECODER] as StringDecoder).write(input as Uint8Array)
      if (string !== '') {
        clearTimeout(timeoutId)

        // This supports characters of length 2.
        iface[kSawKeyPress] = charLengthAt(string, 0) === string.length
        iface.isCompletionEnabled = false

        let length = 0
        for (const character of string) {
          length += character.length
          if (length === string.length) {
            iface.isCompletionEnabled = true
          }

          try {
            (stream[ESCAPE_DECODER] as Generator<undefined, void, string>).next(character)
            // Escape letter at the tail position
            if (length === string.length && character === kEscape) {
              timeoutId = setTimeout(triggerEscape, escapeCodeTimeout)
            }
          } catch (err) {
            // If the generator throws (it could happen in the `keypress`
            // event), we need to restart it.
            stream[ESCAPE_DECODER] = emitKeys(stream)
            stream[ESCAPE_DECODER].next()
            throw err
          }
        }
      }
    } else {
      // Nobody's watching anyway
      stream.removeListener('data', onData)
      stream.on('newListener', onNewListener)
    }
  }

  function onNewListener (event: string): void {
    if (event === 'keypress') {
      stream.on('data', onData)
      stream.removeListener('newListener', onNewListener)
    }
  }

  if (stream.listenerCount('keypress') > 0) {
    stream.on('data', onData)
  } else {
    stream.on('newListener', onNewListener)
  }
}
