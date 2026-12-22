// fs.Utf8Stream: Node 24.11.1's class (lib/internal/streams/fast-utf8-stream.js, itself derived from SonicBoom, MIT,
// Copyright (c) 2017 Matteo Collina), kept line for line over the `fs` members it calls: `open` and `openSync` for
// `dest`, `write` and `writeSync`, `fsync` and `fsyncSync`, `close`, `mkdir` and `mkdirSync`. They are this package's own,
// read from `fs` when a stream is made, so a descriptor is one `fs.open` or `fs.openSync` gave and descriptors 1 and 2
// have no stream behind them (`EBADF`). `options.fs` replaces any of them, as in Node. A synchronous stream opens and
// writes with the `*Sync` calls, which work in a Worker of a cross-origin isolated site only (README.md's Design notes).
//
// Copyright Node.js contributors. All rights reserved.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.

import { spin } from './sync-agent.js'
import { EventEmitter } from 'events'
import { Buffer } from 'buffer'
import { dirname } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { invalidValue, validateBoolean, validateFunction, validateObject, validateOneOf, validateString, validateUint32 } from './validators.js'

/** One of the `fs` calls a stream makes, called as Node's is: a replacement in `options.fs` may take any shape of arguments. */
type FsCall = (...args: any[]) => any

/** The `fs` members `Utf8Stream` calls (Node's `options.fs`). */
export interface Utf8StreamFs {
  write: FsCall
  writeSync: FsCall
  fsync: FsCall
  fsyncSync: FsCall
  close: FsCall
  open: FsCall
  mkdir: FsCall
  mkdirSync: FsCall
  openSync: FsCall
}

/** The `fs` members the stream takes from the package: its nine, and `closeSync`, which closes the descriptor of an `openSync`. */
export interface Utf8StreamMembers extends Utf8StreamFs {
  closeSync: FsCall
}

export interface Utf8StreamOptions {
  dest?: string
  fd?: number
  minLength?: number
  maxLength?: number
  maxWrite?: number
  periodicFlush?: number
  sync?: boolean
  fsync?: boolean
  append?: boolean
  contentMode?: 'utf8' | 'buffer'
  mode?: number | string
  mkdir?: boolean
  retryEAGAIN?: (error: Error, writingLength: number, remainingLength: number) => boolean
  fs?: Partial<Utf8StreamFs>
}

type Failure = Error & { code?: string }
type Timer = { unref?: () => unknown }

/** Where the stream finds the `fs` members it uses: `fs.ts` gives it its own default export once it is built. */
let membersOfFs: (() => Partial<Utf8StreamMembers>) | undefined

/** Makes the stream take its default `fs` members from `members`, read each time a stream is made, so a member `fs` gains later is the one it uses. */
export function useFsMembers (members: () => Partial<Utf8StreamMembers>): void {
  membersOfFs = members
}

const BUSY_WRITE_TIMEOUT = 100
// 16 KB. Don't write more than docker buffer size.
const MAX_WRITE = 16 * 1024
const EMPTY_BUFFER = Buffer.allocUnsafe(0)
const NULL_PROTOTYPE = { __proto__: null } as unknown as Utf8StreamOptions

let nil: Int32Array | undefined

/** A pause of the thread, as Node's `Atomics.wait` does it: only a stream that writes synchronously retries by waiting. A page's main thread may not wait, so it spins. */
function sleep (ms: number): void {
  try {
    nil ??= new Int32Array(new SharedArrayBuffer(4))
    Atomics.wait(nil, 0, 0, ms)
  } catch {
    spin(ms)
  }
}

/** `process.nextTick`, as the realm has it: what `run` throws is the process's uncaught exception. */
function nextTick (run: () => void): void {
  const host = (globalThis as { process?: { nextTick?: (run: () => void) => void } }).process
  if (typeof host?.nextTick === 'function') host.nextTick(run)
  else queueMicrotask(run)
}

function invalidState (message: string): Error & { code: string } {
  return codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${message}`)
}

/**
 * Node's `releaseWritingBuf`: what remains of `writingBuf` after a write of `n` bytes, and of the pending length.
 * `n` counts bytes, so a string holding a multi-byte character is cut by the characters those bytes made up.
 */
function releaseWritingBuf (writingBuf: string | Buffer, len: number, n: number): { writingBuf: string | Buffer, len: number } {
  if (typeof writingBuf === 'string' && Buffer.byteLength(writingBuf) !== n) {
    n = Buffer.from(writingBuf).subarray(0, n).toString().length
  }
  len = Math.max(len - n, 0)
  writingBuf = writingBuf.slice(n)
  return { writingBuf, len }
}

function mergeBuf (bufs: Buffer[], len: number): Buffer {
  if (bufs.length === 0) return EMPTY_BUFFER
  if (bufs.length === 1) return bufs[0] as Buffer
  return Buffer.concat(bufs, len)
}

export class Utf8Stream extends EventEmitter {
  #len = 0
  #fd = -1
  #bufs: any[] = []
  #lens: number[] = []
  #writing = false
  #ending = false
  #reopening = false
  #asyncDrainScheduled = false
  #flushPending = false
  #hwm = 16387 // 16 KB
  #file: string | null = null
  #destroyed = false
  #minLength = 0
  #maxLength = 0
  #maxWrite = MAX_WRITE
  #opening = false
  #periodicFlush = 0
  #periodicFlushTimer: unknown
  #sync = false
  #fsync = false
  #append = true
  #mode: number | string | undefined = 0o666
  #retryEAGAIN: (error: Failure, writingLength: number, remainingLength: number) => boolean = () => true
  #mkdir = false
  #writingBuf: string | Buffer = ''
  #write: (data: unknown) => boolean
  #flush: (callback: (error?: Failure) => void) => void
  #flushSync: () => void
  #actualWrite: () => void
  #fsWriteSync: () => number
  #fsWrite: () => void
  #fs: Utf8StreamFs

  constructor (options: Utf8StreamOptions = NULL_PROTOTYPE) {
    validateObject(options, 'options')
    let { fd } = options as { fd?: number | string }
    const { dest, minLength, maxLength, maxWrite, periodicFlush, sync, append = true, mkdir, retryEAGAIN, fsync, contentMode = 'utf8', mode, fs: overrideFs = {} } = options

    super()

    fd ??= dest

    validateObject(overrideFs, 'options.fs')
    this.#fs = { ...membersOf(), ...overrideFs } as Utf8StreamFs
    validateFunction(this.#fs.write, 'options.fs.write')
    validateFunction(this.#fs.writeSync, 'options.fs.writeSync')
    validateFunction(this.#fs.fsync, 'options.fs.fsync')
    validateFunction(this.#fs.fsyncSync, 'options.fs.fsyncSync')
    validateFunction(this.#fs.close, 'options.fs.close')
    validateFunction(this.#fs.open, 'options.fs.open')
    validateFunction(this.#fs.mkdir, 'options.fs.mkdir')
    validateFunction(this.#fs.mkdirSync, 'options.fs.mkdirSync')

    this.#hwm = Math.max(minLength || 0, this.#hwm)
    this.#minLength = minLength || 0
    this.#maxLength = maxLength || 0
    this.#maxWrite = maxWrite || MAX_WRITE
    this.#periodicFlush = periodicFlush || 0
    this.#sync = sync || false
    this.#fsync = fsync || false
    this.#append = append || false
    this.#mode = mode
    this.#retryEAGAIN = retryEAGAIN || (() => true)
    this.#mkdir = mkdir || false

    validateUint32(this.#hwm, 'options.hwm')
    validateUint32(this.#minLength, 'options.minLength')
    validateUint32(this.#maxLength, 'options.maxLength')
    validateUint32(this.#maxWrite, 'options.maxWrite')
    validateUint32(this.#periodicFlush, 'options.periodicFlush')
    validateBoolean(this.#sync, 'options.sync')
    validateBoolean(this.#fsync, 'options.fsync')
    validateBoolean(this.#append, 'options.append')
    validateBoolean(this.#mkdir, 'options.mkdir')
    validateFunction(this.#retryEAGAIN, 'options.retryEAGAIN')
    validateOneOf(contentMode, 'options.contentMode', ['buffer', 'utf8'])

    if (contentMode === 'buffer') {
      this.#writingBuf = EMPTY_BUFFER
      this.#write = (data) => this.#writeBuffer(data)
      this.#flush = (callback) => { this.#flushBuffer(callback) }
      this.#flushSync = () => { this.#flushBufferSync() }
      this.#actualWrite = () => { this.#actualWriteBuffer() }
      this.#fsWriteSync = () => this.#fs.writeSync(this.#fd, this.#writingBuf)
      this.#fsWrite = () => { this.#fs.write(this.#fd, this.#writingBuf, (...args: unknown[]) => { this.#release(...args as [Failure | null | undefined, number]) }) }
    } else {
      this.#writingBuf = ''
      this.#write = (data) => this.#writeUtf8(data)
      this.#flush = (callback) => { this.#flushUtf8(callback) }
      this.#flushSync = () => { this.#flushSyncUtf8() }
      this.#actualWrite = () => { this.#actualWriteUtf8() }
      this.#fsWriteSync = () => this.#fs.writeSync(this.#fd, this.#writingBuf, 'utf8')
      this.#fsWrite = () => { this.#fs.write(this.#fd, this.#writingBuf, 'utf8', (...args: unknown[]) => { this.#release(...args as [Failure | null | undefined, number]) }) }
    }

    if (typeof fd === 'number') {
      this.#fd = fd
      nextTick(() => { this.emit('ready') })
    } else if (typeof fd === 'string') {
      this.#openFile(fd)
    } else {
      throw invalidArgType('fd', 'one of type number or string', fd)
    }
    if (this.#minLength >= this.#maxWrite) {
      throw invalidValue(RangeError, 'minLength', `should be smaller than maxWrite (${this.#maxWrite})`, this.#minLength)
    }

    this.on('newListener', (name) => {
      // Node writes this to the instance under the name without the `#`, where the flag it means to clear is private.
      if (name === 'drain') (this as unknown as { _asyncDrainScheduled: boolean })._asyncDrainScheduled = false
    })

    if (this.#periodicFlush !== 0) {
      this.#periodicFlushTimer = setInterval(() => { this.flush(null as unknown as undefined) }, this.#periodicFlush)
      ;(this.#periodicFlushTimer as Timer).unref?.()
    }
  }

  write (data: string | Buffer): boolean {
    return this.#write(data)
  }

  flush (callback: (error?: Failure) => void = function (_error) {}): void { this.#flush(callback) }

  flushSync (): void { this.#flushSync() }

  reopen (file?: string): void {
    if (this.#destroyed) {
      throw invalidState('Utf8Stream is destroyed')
    }

    if (this.#opening) {
      this.once('ready', () => { this.reopen(file) })
      return
    }

    if (this.#ending) {
      return
    }

    if (!this.#file) {
      throw codedError(Error, 'ERR_OPERATION_FAILED', 'Operation failed: Unable to reopen a file descriptor, you must pass a file to SonicBoom')
    }

    if (file) {
      this.#file = file
    }
    this.#reopening = true

    if (this.#writing) {
      return
    }

    const fd = this.#fd
    this.once('ready', () => {
      if (fd !== this.#fd) {
        this.#fs.close(fd, (error: Failure | null) => {
          if (error) {
            this.emit('error', error)
          }
        })
      }
    })

    this.#openFile(this.#file)
  }

  end (): void {
    if (this.#destroyed) {
      throw invalidState('Utf8Stream is destroyed')
    }

    if (this.#opening) {
      this.once('ready', () => { this.end() })
      return
    }

    if (this.#ending) {
      return
    }

    this.#ending = true

    if (this.#writing) {
      return
    }

    if (this.#len > 0 && this.#fd >= 0) {
      this.#actualWrite()
    } else {
      this.#actualClose()
    }
  }

  destroy (): void {
    if (this.#destroyed) {
      return
    }
    this.#actualClose()
  }

  get mode (): number | string | undefined { return this.#mode }

  get file (): string | null { return this.#file }

  get fd (): number { return this.#fd }

  get minLength (): number { return this.#minLength }

  get maxLength (): number { return this.#maxLength }

  get writing (): boolean { return this.#writing }

  get sync (): boolean { return this.#sync }

  get fsync (): boolean { return this.#fsync }

  get append (): boolean { return this.#append }

  get periodicFlush (): number { return this.#periodicFlush }

  get contentMode (): 'buffer' | 'utf8' {
    return this.#writingBuf instanceof Buffer ? 'buffer' : 'utf8'
  }

  get mkdir (): boolean { return this.#mkdir }

  [Symbol.dispose] (): void { this.destroy() }

  #release (error?: Failure | null, n?: number): void {
    if (error) {
      if ((error.code === 'EAGAIN' || error.code === 'EBUSY') &&
          this.#retryEAGAIN(error, this.#writingBuf.length, this.#len - this.#writingBuf.length)) {
        if (this.#sync) {
          // This error code should not happen in sync mode, because it is
          // not using the underlining operating system asynchronous functions.
          // However it happens, and so we handle it.
          try {
            sleep(BUSY_WRITE_TIMEOUT)
            this.#release(undefined, 0)
          } catch (retried) {
            this.#release(retried as Failure)
          }
        } else {
          // Let's give the destination some time to process the chunk.
          setTimeout(() => { this.#fsWrite() }, BUSY_WRITE_TIMEOUT)
        }
      } else {
        this.#writing = false

        this.emit('error', error)
      }
      return
    }

    this.emit('write', n)
    const releasedBufObj = releaseWritingBuf(this.#writingBuf, this.#len, n as number)
    this.#len = releasedBufObj.len
    this.#writingBuf = releasedBufObj.writingBuf

    if (this.#writingBuf.length) {
      if (!this.#sync) {
        this.#fsWrite()
        return
      }

      try {
        do {
          const written = this.#fsWriteSync()
          const released = releaseWritingBuf(this.#writingBuf, this.#len, written)
          this.#len = released.len
          this.#writingBuf = released.writingBuf
        } while (this.#writingBuf.length)
      } catch (failure) {
        this.#release(failure as Failure)
        return
      }
    }

    if (this.#fsync) {
      this.#fs.fsyncSync(this.#fd)
    }

    const len = this.#len
    if (this.#reopening) {
      this.#writing = false
      this.#reopening = false
      this.reopen()
    } else if (len > this.#minLength) {
      this.#actualWrite()
    } else if (this.#ending) {
      if (len > 0) {
        this.#actualWrite()
      } else {
        this.#writing = false
        this.#actualClose()
      }
    } else {
      this.#writing = false
      if (this.#sync) {
        if (!this.#asyncDrainScheduled) {
          this.#asyncDrainScheduled = true
          nextTick(() => { this.#emitDrain() })
        }
      } else {
        this.emit('drain')
      }
    }
  }

  #openFile (file: string): void {
    this.#opening = true
    this.#writing = true
    this.#asyncDrainScheduled = false

    // NOTE: 'error' and 'ready' events emitted below only relevant when sonic.sync===false
    // for sync mode, there is no way to add a listener that will receive these

    const fileOpened = (error: Failure | null | undefined, fd?: number): void => {
      if (error) {
        this.#reopening = false
        this.#writing = false
        this.#opening = false

        if (this.#sync) {
          nextTick(() => {
            if (this.listenerCount('error') > 0) {
              this.emit('error', error)
            }
          })
        } else {
          this.emit('error', error)
        }
        return
      }

      const reopening = this.#reopening

      this.#fd = fd as number
      this.#file = file
      this.#reopening = false
      this.#opening = false
      this.#writing = false

      if (this.#sync) {
        nextTick(() => { this.emit('ready') })
      } else {
        this.emit('ready')
      }

      if (this.#destroyed) {
        return
      }

      // start
      if ((!this.#writing && this.#len > this.#minLength) || this.#flushPending) {
        this.#actualWrite()
      } else if (reopening) {
        nextTick(() => { this.emit('drain') })
      }
    }

    const flags = this.#append ? 'a' : 'w'
    const mode = this.#mode

    if (this.#sync) {
      try {
        if (this.#mkdir) this.#fs.mkdirSync(dirname(file), { recursive: true })
        const fd = this.#fs.openSync(file, flags, mode)
        fileOpened(null, fd)
      } catch (failure) {
        fileOpened(failure as Failure)
        throw failure
      }
    } else if (this.#mkdir) {
      this.#fs.mkdir(dirname(file), { recursive: true }, (failure: Failure | null) => {
        if (failure) { fileOpened(failure); return }
        this.#fs.open(file, flags, mode, fileOpened)
      })
    } else {
      this.#fs.open(file, flags, mode, fileOpened)
    }
  }

  #emitDrain (): void {
    const hasListeners = this.listenerCount('drain') > 0
    if (!hasListeners) return
    this.#asyncDrainScheduled = false
    this.emit('drain')
  }

  #actualClose (): void {
    if (this.#fd === -1) {
      this.once('ready', () => { this.#actualClose() })
      return
    }

    if (this.#periodicFlushTimer !== undefined) {
      clearInterval(this.#periodicFlushTimer as Parameters<typeof clearInterval>[0])
    }

    this.#destroyed = true
    this.#bufs = []
    this.#lens = []

    const done = (error?: Failure | null): void => {
      if (error) {
        this.emit('error', error)
        return
      }

      if (this.#ending && !this.#writing) {
        this.emit('finish')
      }
      this.emit('close')
    }

    const closeWrapped = (): void => {
      // We skip errors in fsync
      if (this.#fd !== 1 && this.#fd !== 2) {
        this.#fs.close(this.#fd, done)
      } else {
        done()
      }
    }

    try {
      this.#fs.fsync(this.#fd, closeWrapped)
    } catch {
      // Intentionally empty.
    }
  }

  #actualWriteBuffer (): void {
    this.#writing = true
    this.#writingBuf = this.#writingBuf.length ? this.#writingBuf : mergeBuf(this.#bufs.shift(), this.#lens.shift() as number)

    if (this.#sync) {
      try {
        const written = this.#fs.writeSync(this.#fd, this.#writingBuf)
        this.#release(null, written)
      } catch (failure) {
        this.#release(failure as Failure)
      }
    } else {
      // fs.write will need to copy string to buffer anyway so
      // we do it here to avoid the overhead of calculating the buffer size
      // in releaseWritingBuf.
      this.#writingBuf = Buffer.from(this.#writingBuf)
      this.#fs.write(this.#fd, this.#writingBuf, (...args: unknown[]) => { this.#release(...args as [Failure | null | undefined, number]) })
    }
  }

  #actualWriteUtf8 (): void {
    this.#writing = true
    this.#writingBuf ||= this.#bufs.shift() || ''

    if (this.#sync) {
      try {
        const written = this.#fs.writeSync(this.#fd, this.#writingBuf, 'utf8')
        this.#release(null, written)
      } catch (failure) {
        this.#release(failure as Failure)
      }
    } else {
      this.#fs.write(this.#fd, this.#writingBuf, 'utf8', (...args: unknown[]) => { this.#release(...args as [Failure | null | undefined, number]) })
    }
  }

  #flushBufferSync (): void {
    if (this.#destroyed) {
      throw invalidState('Utf8Stream is destroyed')
    }

    if (this.#fd < 0) {
      throw invalidState('Invalid file descriptor')
    }

    if (!this.#writing && this.#writingBuf.length > 0) {
      this.#bufs.unshift([this.#writingBuf])
      this.#writingBuf = EMPTY_BUFFER
    }

    let buf: Buffer = EMPTY_BUFFER
    while (this.#bufs.length || buf.length) {
      if (buf.length <= 0) {
        buf = mergeBuf(this.#bufs[0], this.#lens[0] as number)
      }
      try {
        const n = this.#fs.writeSync(this.#fd, buf) as number
        buf = buf.subarray(n)
        this.#len = Math.max(this.#len - n, 0)
        if (buf.length <= 0) {
          this.#bufs.shift()
          this.#lens.shift()
        }
      } catch (failure) {
        const error = failure as Failure
        const shouldRetry = error.code === 'EAGAIN' || error.code === 'EBUSY'
        if (shouldRetry && !this.#retryEAGAIN(error, buf.length, this.#len - buf.length)) {
          throw error
        }

        sleep(BUSY_WRITE_TIMEOUT)
      }
    }
  }

  #flushSyncUtf8 (): void {
    if (this.#destroyed) {
      throw invalidState('Utf8Stream is destroyed')
    }

    if (this.#fd < 0) {
      throw invalidState('Invalid file descriptor')
    }

    if (!this.#writing && this.#writingBuf.length > 0) {
      this.#bufs.unshift(this.#writingBuf)
      this.#writingBuf = ''
    }

    let buf = ''
    while (this.#bufs.length || buf) {
      if (buf.length <= 0) {
        buf = this.#bufs[0]
      }
      try {
        const n = this.#fs.writeSync(this.#fd, buf, 'utf8') as number
        const released = releaseWritingBuf(buf, this.#len, n)
        buf = released.writingBuf as string
        this.#len = released.len
        if (buf.length <= 0) {
          this.#bufs.shift()
        }
      } catch (failure) {
        const error = failure as Failure
        const shouldRetry = error.code === 'EAGAIN' || error.code === 'EBUSY'
        if (shouldRetry && !this.#retryEAGAIN(error, buf.length, this.#len - buf.length)) {
          throw error
        }

        sleep(BUSY_WRITE_TIMEOUT)
      }
    }

    try {
      this.#fs.fsyncSync(this.#fd)
    } catch {
      // Skip the error. The fd might not support fsync.
    }
  }

  #callFlushCallbackOnDrain (callback: (error?: Failure) => void): void {
    this.#flushPending = true
    const onDrain = (): void => {
      // Only if _fsync is false to avoid double fsync
      if (!this.#fsync && !this.#destroyed) {
        try {
          this.#fs.fsync(this.#fd, (error: Failure | null) => {
            this.#flushPending = false
            // If the fd is closed, we ignore the error.
            if (error?.code === 'EBADF') {
              callback()
              return
            }
            callback(error as Failure)
          })
        } catch (failure) {
          this.#flushPending = false
          callback(failure as Failure)
        }
      } else {
        this.#flushPending = false
        callback()
      }
      this.off('error', onError)
    }
    const onError = (error: Failure): void => {
      this.#flushPending = false
      callback(error)
      this.off('drain', onDrain)
    }

    this.once('drain', onDrain)
    this.once('error', onError)
  }

  #flushBuffer (callback: (error?: Failure) => void): void {
    validateFunction(callback, 'cb')

    if (this.#destroyed) {
      const error = invalidState('Utf8Stream is destroyed')
      if (callback) {
        callback(error)
        return
      }

      throw error
    }

    if (this.#minLength <= 0) {
      callback?.()
      return
    }

    if (callback) {
      this.#callFlushCallbackOnDrain(callback)
    }

    if (this.#writing) {
      return
    }

    if (this.#bufs.length === 0) {
      this.#bufs.push([])
      this.#lens.push(0)
    }

    this.#actualWrite()
  }

  #flushUtf8 (callback: (error?: Failure) => void): void {
    validateFunction(callback, 'cb')

    if (this.#destroyed) {
      const error = invalidState('Utf8Stream is destroyed')
      if (callback) {
        callback(error)
        return
      }

      throw error
    }

    if (this.#minLength <= 0) {
      callback?.()
      return
    }

    if (callback) {
      this.#callFlushCallbackOnDrain(callback)
    }

    if (this.#writing) {
      return
    }

    if (this.#bufs.length === 0) {
      this.#bufs.push('')
    }

    this.#actualWrite()
  }

  #writeBuffer (data: unknown): boolean {
    if (this.#destroyed) {
      throw invalidState('Utf8Stream is destroyed')
    }

    // Node 24.11.1 takes a Buffer only, not any ArrayBufferView.
    if (!Buffer.isBuffer(data)) {
      throw invalidArgType('data', 'an instance of Buffer', data)
    }

    const len = this.#len + data.length
    const bufs = this.#bufs
    const lens = this.#lens

    if (this.#maxLength && len > this.#maxLength) {
      this.emit('drop', data)
      return this.#len < this.#hwm
    }

    if (
      bufs.length === 0 ||
      (lens[lens.length - 1] as number) + data.length > this.#maxWrite
    ) {
      // As Node 24.11.1 does, which starts the chunk empty: the bytes of the first write are lost and the next stalls
      // (fixed upstream after this version).
      bufs.push([])
      lens.push(data.length)
    } else {
      bufs[bufs.length - 1].push(data)
      lens[lens.length - 1] = (lens[lens.length - 1] as number) + data.length
    }

    this.#len = len

    if (!this.#writing && this.#len >= this.#minLength) {
      this.#actualWrite()
    }

    return this.#len < this.#hwm
  }

  #writeUtf8 (data: unknown): boolean {
    if (this.#destroyed) {
      throw invalidState('Utf8Stream is destroyed')
    }
    validateString(data, 'data')

    const len = this.#len + (data as string).length
    const bufs = this.#bufs

    if (this.#maxLength && len > this.#maxLength) {
      this.emit('drop', data)
      return this.#len < this.#hwm
    }

    if (
      bufs.length === 0 ||
      bufs[bufs.length - 1].length + (data as string).length > this.#maxWrite
    ) {
      bufs.push('' + (data as string))
    } else {
      bufs[bufs.length - 1] += data
    }

    this.#len = len

    if (!this.#writing && this.#len >= this.#minLength) {
      this.#actualWrite()
    }

    return this.#len < this.#hwm
  }
}

// Node's class is called by this name; a minified bundle renames it.
Object.defineProperty(Utf8Stream, 'name', { value: 'Utf8Stream', configurable: true })

/**
 * The nine `fs` members a stream calls, as `fs` has them now. A member `fs` does not have answers with its refusal, as any
 * member of it does. `close` is `fs.close` for a descriptor `fs.open` gave, and `closeSync` for one `openSync` gave, which a
 * synchronous stream holds: `fs.close` has no such descriptor, where Node's has one table.
 */
function membersOf (): Utf8StreamFs {
  if (membersOfFs === undefined) throw invalidState('the fs members of Utf8Stream are not set')
  const fs = membersOfFs()
  const close: FsCall = (fd: number, callback: (error: Failure | null) => void) => {
    // The callback is called on a later tick, after the ones the stream queued before: a descriptor `fs.close` does not know is answered at once there, where Node's `close` is never early.
    const done = (error: Failure | null): void => { nextTick(() => { callback(error) }) }
    fs.close?.(fd, (error: Failure | null) => {
      if (error?.code !== 'EBADF') { done(error); return }
      try {
        fs.closeSync?.(fd)
        done(null)
      } catch (failure) {
        done(failure as Failure)
      }
    })
  }
  return {
    write: fs.write, writeSync: fs.writeSync, fsync: fs.fsync, fsyncSync: fs.fsyncSync, close, open: fs.open,
    mkdir: fs.mkdir, mkdirSync: fs.mkdirSync, openSync: fs.openSync
  } as Utf8StreamFs
}
