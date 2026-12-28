// The `stdio` option as Node reads it: 'pipe', 'ignore', 'inherit' and 'ipc', a
// number (the parent's own descriptor, or a file's), or a stream. A child here
// has no descriptor of its own, so a descriptor or a stream is wired in the
// parent: the child's output is written into it, and its input read from it.

import { inspectedString } from '../arg-errors.js'
import type { LentFile, NodeFileHandle } from '../fs/handle.js'
import { openFiles } from '../fs/open-files.js'
import { codedError } from '../node-errors.js'
import type { StdioMode } from './child.js'

/** A descriptor or a stream that a child's stream is wired to. */
export type Redirect =
  | { readonly kind: 'fd', readonly fd: number, readonly held?: LentFile }
  | { readonly kind: 'stream', readonly stream: unknown }

/**
 * `redirect` with its own hold on the file, taken as `spawn` is called: Node's child gets a duplicate of the descriptor,
 * so the parent may close its copy at once. A descriptor `fs` has no file for is left to `fs` to refuse.
 */
export function holdFile (redirect: Redirect): Redirect
export function holdFile (redirect: Redirect | undefined): Redirect | undefined
export function holdFile (redirect: Redirect | undefined): Redirect | undefined {
  if (redirect?.kind !== 'fd') return redirect
  const handle = openFiles.get(redirect.fd)?.handle
  if (handle === undefined) return redirect
  return { ...redirect, held: (handle.constructor as typeof NodeFileHandle).lend(handle) }
}

/** Lets the held file go, once nothing more is read or written for the child. */
export function releaseFile (redirect: Redirect | undefined): void {
  if (redirect?.kind === 'fd') redirect.held?.release()
}

export interface Stdio {
  readonly modes: [StdioMode, StdioMode, StdioMode]
  readonly redirects: [Redirect | undefined, Redirect | undefined, Redirect | undefined]
  readonly ipc: boolean
  /** The number asked for the channel: what a WASIX program reads in `NODE_CHANNEL_FD`. */
  readonly ipcFd?: number
  /** The entries past stderr: a pipe to the parent, or what one is wired to. */
  readonly extra: ReadonlyArray<{ readonly fd: number, readonly redirect?: Redirect }>
  /** How many entries `child.stdio` has, as Node's: one for each asked, three at least. */
  readonly length: number
  /** An entry a child here cannot have: Node throws nothing, so it is the child's failure. */
  readonly refusal?: string
}

interface ProcessStreams { readonly stdin?: unknown, readonly stdout?: unknown, readonly stderr?: unknown }

function processStreams (): ProcessStreams {
  return (globalThis as { process?: ProcessStreams }).process ?? {}
}

function invalidStdio (value: unknown): TypeError {
  const shown = typeof value === 'string' ? inspectedString(value) : typeof value === 'object' && value !== null ? `${value.constructor?.name ?? 'Object'} {}` : String(value)
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'stdio' is invalid. Received ${shown}`)
}

const STRINGS: ReadonlySet<unknown> = new Set(['pipe', 'ignore', 'inherit', 'overlapped', 'ipc'])

/** A stream of a child's own pipe, as `spawn('b', { stdio: [a.stdout] })` hands one on. */
export const CHILD_PIPE = Symbol.for('orivon.child_process.pipe')

interface StreamLike {
  readonly fd?: unknown
  readonly on?: unknown
  readonly write?: unknown
  readonly connect?: unknown
}

/**
 * `stdio` as three modes, what each is wired to, and whether an IPC channel was
 * asked for. A value Node would refuse throws Node's own error here. Node's
 * numbers 0 to 2 name the parent's streams.
 */
export function readStdio (stdio: unknown, sync = false): Stdio {
  if (stdio !== undefined && stdio !== null && typeof stdio === 'string' && (!STRINGS.has(stdio) || stdio === 'ipc')) throw invalidStdio(stdio)
  if (stdio !== undefined && stdio !== null && typeof stdio !== 'string' && !Array.isArray(stdio)) throw invalidStdio(stdio)
  const list: readonly unknown[] = typeof stdio === 'string' ? [stdio, stdio, stdio] : (stdio as readonly unknown[] | undefined | null) ?? []
  const modes: [StdioMode, StdioMode, StdioMode] = ['pipe', 'pipe', 'pipe']
  const redirects: Stdio['redirects'] = [undefined, undefined, undefined]
  let ipc = false
  let ipcFd: number | undefined
  const extra: Array<{ fd: number, redirect?: Redirect }> = []
  let refusal: string | undefined
  for (let index = 0; index < Math.max(list.length, 3); index++) {
    const entry = list[index]
    if (entry === 'ipc') {
      if (sync) throw codedError(Error, 'ERR_IPC_SYNC_FORK', 'IPC cannot be used with synchronous forks')
      if (ipc) throw codedError(Error, 'ERR_IPC_ONE_PIPE', 'Child process can have only one IPC pipe')
      ipc = true
      ipcFd = index
      if (index < 3) modes[index] = 'ignore'
      continue
    }
    if (entry === undefined || entry === null) {
      // Past the three standard streams Node leaves a missing entry closed.
      if (index < 3) modes[index] = 'pipe'
      continue
    }
    if (index >= 3) {
      // The parent has no descriptor past stderr to hand down, so 'inherit', like 'ignore', leaves the child's closed.
      if (entry === 'ignore' || entry === 'inherit') continue
      if (sync) refusal = 'a synchronous child has stdin, stdout and stderr only'
      else if (entry === 'pipe' || entry === 'overlapped') extra.push({ fd: index })
      else if (typeof entry === 'string') throw invalidStdio(entry)
      else if (typeof entry === 'number') {
        if (!Number.isInteger(entry) || entry < 0) throw invalidStdio(entry)
        const standard = [processStreams().stdin, processStreams().stdout, processStreams().stderr][entry]
        extra.push({ fd: index, redirect: entry < 3 ? { kind: 'stream', stream: standard } : { kind: 'fd', fd: entry } })
      } else {
        const own = processStreams()
        const redirect = redirectOfStream(entry, index)
        extra.push({ fd: index, redirect: redirect === 'inherit' ? { kind: 'stream', stream: [own.stdin, own.stdout, own.stderr][index] } : redirect })
      }
      continue
    }
    if (entry === 'pipe' || entry === 'overlapped') modes[index] = 'pipe'
    else if (entry === 'ignore' || entry === 'inherit') modes[index] = entry
    else if (typeof entry === 'string') throw invalidStdio(entry)
    else if (typeof entry === 'number') {
      if (!Number.isInteger(entry) || entry < 0) throw invalidStdio(entry)
      if (entry === index) modes[index] = 'inherit'
      else {
        modes[index] = 'ignore'
        const standard = [processStreams().stdin, processStreams().stdout, processStreams().stderr][entry]
        redirects[index] = entry < 3 ? { kind: 'stream', stream: standard } : { kind: 'fd', fd: entry }
      }
    } else {
      const redirect = redirectOfStream(entry, index)
      modes[index] = redirect === 'inherit' ? 'inherit' : 'ignore'
      if (redirect !== 'inherit') redirects[index] = redirect
    }
  }
  return { modes, redirects, ipc, extra, length: Math.max(list.length, 3), ...(ipcFd === undefined ? {} : { ipcFd }), ...(refusal === undefined ? {} : { refusal }) }
}

/** Node takes a stream that stands for something open: the parent's own, one with a descriptor, a socket, or a child's pipe. */
function redirectOfStream (entry: unknown, index: number): Redirect | 'inherit' {
  if (typeof entry !== 'object' || entry === null) throw invalidStdio(entry)
  const own = processStreams()
  if (entry === [own.stdin, own.stdout, own.stderr][index]) return 'inherit'
  if (entry === own.stdin || entry === own.stdout || entry === own.stderr) return { kind: 'stream', stream: entry }
  const stream = entry as StreamLike & Record<symbol, unknown>
  if (typeof stream.fd === 'number') return { kind: 'fd', fd: stream.fd }
  if ((stream[CHILD_PIPE] === true || typeof stream.connect === 'function') && typeof stream.on === 'function') return { kind: 'stream', stream }
  throw invalidStdio(entry)
}

interface Fs {
  write (fd: number, buffer: Uint8Array, offset: number, length: number, position: null, callback: (error: Error | null, written: number) => void): void
  read (fd: number, buffer: Uint8Array, offset: number, length: number, position: null, callback: (error: Error | null, read: number) => void): void
}

async function files (): Promise<Fs> {
  return (await import('../fs/fs.js')) as unknown as Fs
}

/** `fs`'s calls on the held file, whose number the parent may have closed. */
function heldFiles (held: LentFile): Fs {
  return {
    write: (_fd, buffer, offset, length, _position, callback) => { held.write(buffer, offset, length).then((written) => { callback(null, written) }, (error: Error) => { callback(error, 0) }) },
    read: (_fd, buffer, offset, length, _position, callback) => { held.read(buffer, offset, length).then((read) => { callback(null, read) }, (error: Error) => { callback(error, 0) }) }
  }
}

const filesOf = async (redirect: Redirect & { kind: 'fd' }): Promise<Fs> => redirect.held === undefined ? await files() : heldFiles(redirect.held)

/** One chain per descriptor, so two streams of one file (stdout and stderr) are written in the order they came. */
const chains = new Map<number, Promise<void>>()

function writeAll (fs: Fs, fd: number, data: Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    const step = (offset: number): void => {
      fs.write(fd, data, offset, data.length - offset, null, (error, written) => {
        // A descriptor that takes no more drops what is left, as a child writing to a closed pipe does.
        if (error !== null || written <= 0 || offset + written >= data.length) resolve()
        else step(offset + written)
      })
    }
    step(0)
  })
}

/** Writes a child's output into `redirect`; the promise settles when the data has been taken. */
export function writeTo (redirect: Redirect, data: Uint8Array): Promise<void> {
  if (redirect.kind === 'stream') {
    return new Promise((resolve) => {
      const target = redirect.stream as { write?: (chunk: Uint8Array, callback: () => void) => unknown }
      if (typeof target.write !== 'function') { resolve(); return }
      target.write(data, () => { resolve() })
    })
  }
  const { fd } = redirect
  const next = (chains.get(fd) ?? Promise.resolve()).then(async () => { await writeAll(await filesOf(redirect), fd, data) })
  chains.set(fd, next)
  return next
}

/** Feeds `redirect`'s data to a child's standard input, then `end`. No more is read until `post` calls `taken`. */
export function readFrom (redirect: Redirect, post: (data: Uint8Array, taken: () => void) => void, end: () => void): void {
  if (redirect.kind === 'stream') {
    const source = redirect.stream as { on?: (event: string, listener: (chunk?: unknown) => void) => unknown, pause?: () => void, resume?: () => void, readableEnded?: boolean, destroyed?: boolean }
    if (typeof source.on !== 'function' || source.readableEnded === true || source.destroyed === true) { end(); return }
    source.on('data', (chunk) => {
      let taken = false
      let paused = false
      post(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk as Uint8Array), () => {
        taken = true
        if (paused) source.resume?.()
      })
      if (!taken && source.pause !== undefined) { paused = true; source.pause() }
    })
    // A stream destroyed or failed closes without ending, and the child's input is over all the same.
    let over = false
    const finish = (): void => { if (!over) { over = true; end() } }
    source.on('end', finish)
    source.on('close', finish)
    return
  }
  const { fd } = redirect
  void filesOf(redirect).then((fs) => {
    const buffer = new Uint8Array(65536)
    const step = (): void => {
      fs.read(fd, buffer, 0, buffer.length, null, (error, read) => {
        if (error !== null || read <= 0) { end(); return }
        // The next read is its own turn, so a reader that takes at once does not deepen the stack.
        post(buffer.slice(0, read), () => { queueMicrotask(step) })
      })
    }
    step()
  }, () => { end() })
}
