// `util.getSystemErrorName`, `getSystemErrorMessage`, `getSystemErrorMap` and the two errors `_errnoException` and
// `_exceptionWithHostPort` build, from Node 24.11.1's lib/util.js and lib/internal/errors.js: the same checks of `err`, the
// same table (util-system-errors-table.ts: Linux x64, the platform this package answers as) and the same error shapes
// (`errno`, `code`, `syscall`, `address`, `port`, the message `connect ECONNREFUSED 127.0.0.1:80 - Local (x)`).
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

import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { SYSTEM_ERRORS } from './util-system-errors-table.js'

/** Name and sentence by errno, built once: what `getSystemErrorName` and `getSystemErrorMessage` read. */
const BY_ERRNO: ReadonlyMap<number, readonly [name: string, message: string]> = new Map(SYSTEM_ERRORS.map(([errno, name, message]) => [errno, [name, message]]))

/** A negative safe integer: `err` as Node's `getSystemErrorName` and `getSystemErrorMessage` accept it. */
function checkErrno (err: unknown): number {
  if (typeof err !== 'number') throw invalidArgType('err', 'of type number', err)
  if (err >= 0 || !Number.isSafeInteger(err)) throw outOfRangeError('err', 'a negative integer', err)
  return err
}

/** Node's `getSystemErrorName`: libuv's name for a negative errno, `Unknown system error <errno>` for one it has none for. */
export function getSystemErrorName (err: number): string {
  const errno = checkErrno(err)
  return BY_ERRNO.get(errno)?.[0] ?? `Unknown system error ${String(errno)}`
}

/**
 * Node's `getSystemErrorMessage`: libuv's sentence for a negative errno, `Unknown system error <errno>` for one it has none
 * for. Node hands the number to libuv as a 32-bit integer, so one below -2147483648 is that number in the sentence.
 */
export function getSystemErrorMessage (err: number): string {
  const errno = checkErrno(err)
  return BY_ERRNO.get(errno)?.[1] ?? `Unknown system error ${String(Math.max(errno, -2147483648))}`
}

/** Node's `getSystemErrorMap`: a new `Map` from errno to a new `[name, message]` pair at every call, so no caller changes what the next one reads. */
export function getSystemErrorMap (): Map<number, [name: string, message: string]> {
  return new Map(SYSTEM_ERRORS.map(([errno, name, message]) => [errno, [name, message]]))
}

/** Whether `Error.stackTraceLimit` may be set: Node leaves it alone when a program froze it. */
function stackTraceLimitWritable (): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')
  if (descriptor === undefined) return Object.isExtensible(Error)
  return Object.hasOwn(descriptor, 'writable') ? descriptor.writable === true : descriptor.set !== undefined
}

/** `build()` with the stack cut above `hide`, and made without a stack of its own first, as Node builds these two. */
function withoutFrames<E extends Error> (build: () => E, hide: (...args: never[]) => unknown): E {
  const capture = (Error as unknown as { captureStackTrace?: (target: object, above?: unknown) => void }).captureStackTrace
  if (!stackTraceLimitWritable()) return build()
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 0
  let error: E
  try {
    error = build()
  } finally {
    Error.stackTraceLimit = limit
  }
  capture?.(error, hide)
  return error
}

/** What Node calls `ErrnoException`: `constructor` reads as `Error`, as for every error Node builds this way. */
class ErrnoException extends Error {
  declare errno: number
  declare code: string
  declare syscall: string

  constructor (err: number, syscall: string, original?: string) {
    const code = getSystemErrorName(err)
    super(original ? `${syscall} ${code} ${original}` : `${syscall} ${code}`)
    this.errno = err
    this.code = code
    this.syscall = syscall
  }

  override get ['constructor'] (): ErrorConstructor {
    return Error
  }
}

/** What Node calls `ExceptionWithHostPort`. */
class ExceptionWithHostPort extends Error {
  declare errno: number
  declare code: string
  declare syscall: string
  declare address: string | undefined
  declare port?: number

  constructor (err: number, syscall: string, address?: string, port?: number, additional?: string) {
    const code = getSystemErrorName(err)
    let details = ''
    if (port !== undefined && port > 0) details = ` ${String(address)}:${String(port)}`
    else if (address) details = ` ${address}`
    if (additional) details += ` - Local (${additional})`
    super(`${syscall} ${code}${details}`)
    this.errno = err
    this.code = code
    this.syscall = syscall
    this.address = address
    if (port) this.port = port
  }

  override get ['constructor'] (): ErrorConstructor {
    return Error
  }
}

/** Node's `util._errnoException(err, syscall[, original])`. Its arguments are read as a list, as Node's are, so that its `length` is Node's 0. */
export function _errnoException (...args: [err: number, syscall: string, original?: string]): Error & { errno: number, code: string, syscall: string } {
  return withoutFrames(() => new ErrnoException(...args), _errnoException)
}

/** Node's `util._exceptionWithHostPort(err, syscall, address[, port[, additional]])`. */
export function _exceptionWithHostPort (...args: [err: number, syscall: string, address?: string, port?: number, additional?: string]): Error & { errno: number, code: string, syscall: string, address: string | undefined, port?: number } {
  return withoutFrames(() => new ExceptionWithHostPort(...args), _exceptionWithHostPort)
}
