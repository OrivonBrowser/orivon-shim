// Descriptors 0, 1 and 2: process.stdin, process.stdout and process.stderr, as a character device each. They are sides of
// the table of open files (open-files.ts) like any other, so both families, the streams and Utf8Stream reach them.

import { Buffer } from 'buffer'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { handleOverBlocking, type SyncFileHandleWire } from './open-files.js'
import { fsError } from './errors.js'

interface Writable { write: (chunk: Uint8Array) => unknown }
interface Readable {
  read: () => Uint8Array | string | null
  once: (event: string, listener: () => void) => unknown
  off?: (event: string, listener: () => void) => unknown
  readableEnded?: boolean
  _readableState?: { ended?: boolean }
}

const realm = (): { stdin: Readable, stdout: Writable, stderr: Writable } => (globalThis as unknown as { process: { stdin: Readable, stdout: Writable, stderr: Writable } }).process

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

/** Up to `length` bytes of stdin now: empty at its end, `undefined` when it has none yet. */
function pull (length: number): Uint8Array | undefined {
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

/** `stdin` answers what it has, `EAGAIN` when it has nothing yet. */
function inputWire (): SyncFileHandleWire {
  return {
    read: ({ length }) => {
      const bytes = pull(length)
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
    const bytes = pull(length)
    if (bytes !== undefined) return bytes
    const { stdin } = realm()
    await new Promise<void>((resolve) => {
      const wake = (): void => { stdin.off?.('readable', wake); stdin.off?.('end', wake); resolve() }
      stdin.once('readable', wake)
      stdin.once('end', wake)
    })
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
