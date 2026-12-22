// Descriptors 0, 1 and 2: process.stdin, process.stdout and process.stderr, as a character device each. They are sides of
// the table of open files (open-files.ts) like any other, so both families, the streams and Utf8Stream reach them.

import { Buffer } from 'buffer'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { handleOverBlocking, type SyncFileHandleWire } from './open-files.js'
import { fsError } from './errors.js'
import { PipeReader, STDIN_PIPE, type PublishedStdin } from '../worker/stdin-pipe.js'

interface Writable { write: (chunk: Uint8Array) => unknown }
interface Readable {
  read: () => Uint8Array | string | null
  once: (event: string, listener: () => void) => unknown
  off?: (event: string, listener: () => void) => unknown
  readableEnded?: boolean
  readableLength?: number
  _readableState?: { ended?: boolean }
}

const realm = (): { stdin: Readable, stdout: Writable, stderr: Writable } => (globalThis as unknown as { process: { stdin: Readable, stdout: Writable, stderr: Writable } }).process

/** The names Linux gives descriptor 0, which a whole-file read takes as it takes the number. */
export function descriptorPath (path: unknown): 0 | undefined {
  return path === '/dev/stdin' || path === '/dev/fd/0' || path === '/proc/self/fd/0' ? 0 : undefined
}

const DEVICE: FileStat = { size: 0, isFile: false, isDirectory: false, mtimeMs: 0 }

/** A device takes neither of these, as Node answers for a terminal and for /dev/null. */
const invalid = (syscall: string): never => { throw fsError('EINVAL', 'invalid argument', syscall) }

let writing = false

/**
 * Node's writeSync goes to the descriptor, never through the stream's own `write`, so a program that replaced it with a
 * function that writes to the descriptor would call itself for ever: the call made inside one goes to the stream class's.
 */
function put (stream: Writable, chunk: Uint8Array): void {
  const write = writing ? (Object.getPrototypeOf(stream) as Writable).write : stream.write
  const outer = writing
  writing = true
  try {
    write.call(stream, chunk)
  } finally {
    writing = outer
  }
}

/** Bytes process.stdin gave beyond what was asked. */
let held: Uint8Array | undefined

/** The shared-memory pipe descriptor 0 reads, in a child of a cross-origin isolated app (../worker/stdin-pipe.ts). */
function published (): PublishedStdin | undefined {
  return (globalThis as unknown as Record<symbol, PublishedStdin | undefined>)[STDIN_PIPE]
}

let reader: PipeReader | undefined

/**
 * The pipe descriptor 0 reads next, where there is one: what `process.stdin` has already taken from it comes first.
 */
export function stdinPipe (): PipeReader | undefined {
  const source = published()
  if (source === undefined || (source.stream && (held !== undefined || (realm().stdin.readableLength ?? 0) > 0))) return undefined
  if (reader?.buffer !== source.buffer) reader = new PipeReader(source.buffer)
  return reader
}

/** Up to `length` bytes of stdin now: empty at its end, `undefined` when it has none yet. `blocking` waits where a pipe can. */
function pull (length: number, blocking = false): Uint8Array | undefined {
  const pipe = stdinPipe()
  if (pipe !== undefined) return blocking ? pipe.readSync(length) : pipe.readNow(length)
  const { stdin } = realm()
  if (held === undefined) {
    const chunk = stdin.read()
    if (chunk === null) {
      const state = stdin._readableState
      return state === undefined || state.ended === true || stdin.readableEnded === true ? new Uint8Array(0) : undefined
    }
    held = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
  }
  const bytes = held.subarray(0, length)
  held = held.length > bytes.length ? held.subarray(bytes.length) : undefined
  return bytes
}

/** A pipe blocks until it has something, as Node's; else `stdin` answers what it has, `EAGAIN` when it has nothing yet. */
function inputWire (): SyncFileHandleWire {
  return {
    read: ({ length }) => {
      const bytes = pull(length, true)
      if (bytes === undefined) throw fsError('EAGAIN', 'resource temporarily unavailable', 'read')
      return bytes
    },
    write: () => { throw fsError('EBADF', 'bad file descriptor', 'write') },
    stat: () => DEVICE,
    truncate: () => invalid('ftruncate'),
    sync: () => invalid('fsync'),
    close: () => {}
  }
}

function outputWire (name: 'stdout' | 'stderr'): SyncFileHandleWire {
  return {
    read: () => { throw fsError('EBADF', 'bad file descriptor', 'read') },
    write: ({ data }) => {
      put(realm()[name], Buffer.from(data.slice()))
      return data.length
    },
    stat: () => DEVICE,
    truncate: () => invalid('ftruncate'),
    sync: () => invalid('fsync'),
    close: () => {}
  }
}

/** A read of the callback family waits for stdin, where the synchronous one cannot. */
async function awaitInput (length: number): Promise<Uint8Array> {
  for (;;) {
    const pipe = stdinPipe()
    const seen = pipe?.sequence ?? 0
    const bytes = pull(length)
    if (bytes !== undefined) return bytes
    if (pipe !== undefined) {
      const release = published()?.hold?.()
      try { await pipe.changed(seen) } finally { release?.() }
      continue
    }
    const { stdin } = realm()
    await new Promise<void>((resolve) => {
      const wake = (): void => { stdin.off?.('readable', wake); stdin.off?.('end', wake); resolve() }
      stdin.once('readable', wake)
      stdin.once('end', wake)
    })
  }
}

/** A forked child's pipes past stderr, by descriptor, as far as `fs` needs one (../child-process/extra-pipe.ts). */
interface ExtraPipe {
  read: (length?: number) => Promise<Uint8Array>
  readNow: (length?: number) => Uint8Array | undefined
  write: (bytes: Uint8Array) => Promise<void>
  end: () => void
}

export function extraPipe (fd: number): ExtraPipe | undefined {
  return (globalThis as unknown as Record<symbol, Map<number, ExtraPipe> | undefined>)[Symbol.for('orivon.process.pipes')]?.get(fd)
}

/** The sides of a descriptor past stderr. A synchronous read answers what has arrived, `EAGAIN` before it, as for a non-blocking pipe. */
export function pipeSides (pipe: ExtraPipe): { asynchronous: FileHandle, blocking: SyncFileHandleWire } {
  const blocking: SyncFileHandleWire = {
    read: ({ length }) => {
      const bytes = pipe.readNow(length)
      if (bytes === undefined) throw fsError('EAGAIN', 'resource temporarily unavailable', 'read')
      return bytes
    },
    write: ({ data }) => { pipe.write(data).catch(() => {}); return data.length },
    stat: () => DEVICE,
    truncate: () => invalid('ftruncate'),
    sync: () => invalid('fsync'),
    close: () => { pipe.end() }
  }
  return {
    asynchronous: {
      ...handleOverBlocking(blocking),
      read: async ({ length }) => await pipe.read(length),
      write: async ({ data }) => { await pipe.write(data); return data.length },
      close: async () => { pipe.end() }
    },
    blocking
  }
}

/** The two sides of descriptor `fd`, for the table. */
export function standardSides (fd: 0 | 1 | 2): { asynchronous: FileHandle, blocking: SyncFileHandleWire } {
  if (fd !== 0) {
    const blocking = outputWire(fd === 1 ? 'stdout' : 'stderr')
    return { asynchronous: handleOverBlocking(blocking), blocking }
  }
  const blocking = inputWire()
  return { asynchronous: { ...handleOverBlocking(blocking), read: async ({ length }) => await awaitInput(length) }, blocking }
}
