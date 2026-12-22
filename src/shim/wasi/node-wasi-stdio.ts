// The descriptors `stdin`, `stdout` and `stderr` of `new WASI` name. 0, 1 and 2 are the process's own streams; any other
// number is a descriptor of the shim's table (`fs.openSync`, `fs.open`), read and written at its own cursor, as Node
// reads and writes the host descriptor it is given.

import { fileOf, read, readSync, write, writeSync } from '../fs/handle.js'
import { stdinPipe } from '../fs/std-descriptors.js'

export interface InputDescriptor {
  /** At most `max` bytes, empty at the end of input; EAGAIN when a pipe has nothing yet and the thread cannot wait. */
  readSync (max: number): Uint8Array
  read (max: number): Promise<Uint8Array>
}

export interface OutputDescriptor {
  writeSync (bytes: Uint8Array): void
  write (bytes: Uint8Array): Promise<void>
}

interface PipeLike {
  read?: () => Uint8Array | string | null
  once?: (event: string, listener: () => void) => unknown
  off?: (event: string, listener: () => void) => unknown
  readonly readableEnded?: boolean
}

interface OutputStreamLike {
  write (chunk: Uint8Array): boolean
  once (event: string, listener: () => void): unknown
}

const EMPTY = new Uint8Array(0)

function badFd (syscall: string): Error & { code: string } {
  return Object.assign(new Error(`EBADF: bad file descriptor, ${syscall}`), { code: 'EBADF' })
}

/** Whether `fd` is one a program's standard streams can be: a standard descriptor, or an open file of the table. */
export function isDescriptor (fd: number): boolean {
  return fd <= 2 || fileOf(fd) !== undefined
}

/** process.stdin, read without waiting: what has arrived, or its end. */
function processInput (): InputDescriptor {
  let pending: Uint8Array = EMPTY
  const stdin = (): PipeLike => (globalThis.process as unknown as { stdin: PipeLike }).stdin
  /** Null when nothing has arrived and more may. */
  const take = (max: number): Uint8Array | null => {
    if (pending.length === 0) {
      const stream = stdin()
      // A page with no `stream` module has a stand-in that has no `read`: it is at its end, as /dev/null is.
      if (typeof stream.read !== 'function' || stream.readableEnded === true) return EMPTY
      const chunk = stream.read()
      if (chunk === null) return null
      pending = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
    }
    const out = pending.subarray(0, max)
    pending = pending.subarray(out.length)
    return out
  }
  return {
    readSync: (max) => {
      // A shared pipe blocks until it has something, as Node's read of descriptor 0.
      const pipe = pending.length === 0 ? stdinPipe() : undefined
      if (pipe !== undefined) return pipe.readSync(max)
      const bytes = take(max)
      if (bytes === null) throw Object.assign(new Error('EAGAIN: resource temporarily unavailable, read'), { code: 'EAGAIN' })
      return bytes
    },
    read: async (max) => {
      for (;;) {
        const pipe = pending.length === 0 ? stdinPipe() : undefined
        if (pipe !== undefined) return await pipe.read(max)
        const bytes = take(max)
        if (bytes !== null) return bytes
        await new Promise<void>((resolve) => {
          const stream = stdin()
          const done = (): void => {
            for (const event of ['readable', 'end', 'close']) stream.off?.(event, done)
            resolve()
          }
          for (const event of ['readable', 'end', 'close']) stream.once?.(event, done)
        })
      }
    }
  }
}

export function inputDescriptor (fd: number): InputDescriptor {
  if (fd === 0) return processInput()
  if (fd <= 2) {
    const refuse = (): never => { throw badFd('read') }
    return { readSync: refuse, read: async () => refuse() }
  }
  return {
    readSync: (max) => {
      const buffer = new Uint8Array(max)
      return buffer.subarray(0, readSync(fd, buffer, 0, max, null))
    },
    read: async (max) => await new Promise((resolve, reject) => {
      const buffer = new Uint8Array(max)
      read(fd, buffer, 0, max, null, (error: Error | null, count: number) => {
        if (error !== null) reject(error)
        else resolve(buffer.subarray(0, count))
      })
    })
  }
}

export function outputDescriptor (fd: number): OutputDescriptor {
  if (fd === 1 || fd === 2) {
    const stream = (): OutputStreamLike => (globalThis.process as unknown as Record<'stdout' | 'stderr', OutputStreamLike>)[fd === 1 ? 'stdout' : 'stderr']
    return {
      writeSync: (bytes) => { stream().write(bytes.slice()) },
      write: async (bytes) => {
        const target = stream()
        if (!target.write(bytes.slice())) await new Promise<void>((resolve) => { target.once('drain', resolve) })
      }
    }
  }
  if (fd === 0) {
    const refuse = (): never => { throw badFd('write') }
    return { writeSync: refuse, write: async () => refuse() }
  }
  return {
    writeSync: (bytes) => {
      for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at, null)
    },
    write: async (bytes) => {
      for (let at = 0; at < bytes.length;) {
        at += await new Promise<number>((resolve, reject) => {
          write(fd, bytes, at, bytes.length - at, null, (error: Error | null, count: number) => {
            if (error !== null) reject(error)
            else resolve(count)
          })
        })
      }
    }
  }
}
