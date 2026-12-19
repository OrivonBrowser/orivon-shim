// `readline.cursorTo`, `moveCursor`, `clearLine` and `clearScreenDown`: the escape sequences that move the cursor and erase text,
// written to any stream that has `write`. Node 24.11.1's `internal/readline/callbacks`, with its validators as this package's
// argument errors.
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

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { CSI } from './readline-utils.js'

/** What these functions write to: a stream, or anything with a `write` that takes the text and a callback. */
export interface CursorStream {
  write: (data: string, callback?: (error?: Error | null) => void) => boolean
}

type Callback = (error?: Error | null) => void

const {
  kClearLine,
  kClearScreenDown,
  kClearToLineBeginning,
  kClearToLineEnd
} = CSI

function validateCallback (callback: unknown): void {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
}

/** Moves the cursor to the x and y coordinate on the given stream. */
export function cursorTo (stream: CursorStream | null | undefined, x: unknown, y?: unknown, callback?: Callback): boolean {
  if (callback !== undefined) {
    validateCallback(callback)
  }

  if (typeof y === 'function') {
    callback = y as Callback
    y = undefined
  }

  if (Number.isNaN(x)) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', "The argument 'x' is invalid. Received NaN")
  if (Number.isNaN(y)) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', "The argument 'y' is invalid. Received NaN")

  if (stream === null || stream === undefined || (typeof x !== 'number' && typeof y !== 'number')) {
    if (typeof callback === 'function') process.nextTick(callback, null)
    return true
  }

  if (typeof x !== 'number') throw codedError(TypeError, 'ERR_INVALID_CURSOR_POS', 'Cannot set cursor row without setting its column')

  const data = typeof y !== 'number' ? CSI`${x + 1}G` : CSI`${y + 1};${x + 1}H`
  return stream.write(data, callback)
}

/** Moves the cursor relative to its current location. */
export function moveCursor (stream: CursorStream | null | undefined, dx: number, dy: number, callback?: Callback): boolean {
  if (callback !== undefined) {
    validateCallback(callback)
  }

  if (stream === null || stream === undefined || !(dx || dy)) {
    if (typeof callback === 'function') process.nextTick(callback, null)
    return true
  }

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

  return stream.write(data, callback)
}

/**
 * Clears the current line the cursor is on:
 *   -1 for left of the cursor
 *   +1 for right of the cursor
 *    0 for the entire line
 */
export function clearLine (stream: CursorStream | null | undefined, dir: number, callback?: Callback): boolean {
  if (callback !== undefined) {
    validateCallback(callback)
  }

  if (stream === null || stream === undefined) {
    if (typeof callback === 'function') process.nextTick(callback, null)
    return true
  }

  const type = dir < 0 ? kClearToLineBeginning : dir > 0 ? kClearToLineEnd : kClearLine
  return stream.write(type, callback)
}

/** Clears the screen from the current position of the cursor down. */
export function clearScreenDown (stream: CursorStream | null | undefined, callback?: Callback): boolean {
  if (callback !== undefined) {
    validateCallback(callback)
  }

  if (stream === null || stream === undefined) {
    if (typeof callback === 'function') process.nextTick(callback, null)
    return true
  }

  return stream.write(kClearScreenDown, callback)
}
