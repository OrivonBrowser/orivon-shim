// A `FileHandle` (src/contracts/handles.ts) over the web's own `FileSystemFileHandle`, which is what
// `showSaveFilePicker` returns. The picked-path table holds `FileHandle`s only, so a saved-to file is
// adapted here and then reached like any other pick. README.md's Design notes, "A saved-to file", has the
// commit rule.

import type { FileHandle, FileStat } from '../contracts/handles.js'
import { refuse } from './errors.js'

/** The slice of `FileSystemFileHandle` this adapter uses, so a test can stand in for it. */
export interface WebFileHandle {
  readonly name: string
  getFile: () => Promise<File>
  createWritable: (options?: { keepExistingData?: boolean }) => Promise<WebWritable>
}

export interface WebWritable {
  write: (chunk: { type: 'write', position: number, data: Uint8Array }) => Promise<void>
  truncate: (size: number) => Promise<void>
  close: () => Promise<void>
  abort?: () => Promise<void>
}

/** The Orivon error code a failed web call is closest to, which the Node shim then maps to an errno. */
function codeOf (error: unknown): string {
  switch ((error as { name?: string }).name) {
    case 'NotAllowedError': case 'SecurityError': return 'denied'
    case 'NotFoundError': return 'notFound'
    case 'QuotaExceededError': return 'limit'
    case 'InvalidStateError': return 'closed'
    default: return 'internal'
  }
}

function asOrivonError (error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  return Object.assign(new Error(message), { code: codeOf(error) })
}

let serial = 0

export function fileHandleFromWeb (web: WebFileHandle): FileHandle {
  let writable: WebWritable | undefined
  /** The file as the open writer has it, so that asking for its size (each append does) needs no commit. */
  let written: { size: number, mtimeMs: number } | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let finish: () => void = () => {}
  const closed = new Promise<void>((resolve) => { finish = resolve })

  /** One call at a time, so two writes never race to open two writers on one file. */
  const inOrder = async <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run)
    queue = next.catch(() => {})
    try {
      return await next
    } catch (error) {
      throw asOrivonError(error)
    }
  }
  /** A call on the writer. A web stream that failed one fails every later one, so it is dropped and the next call opens another. */
  const onWriter = async (held: WebWritable, call: () => Promise<void>): Promise<void> => {
    try {
      await call()
    } catch (error) {
      writable = undefined
      await held.abort?.().catch(() => {})
      throw error
    }
  }
  /** Commits what the writer holds: a web writer shows nothing on disk until it closes. */
  const commit = async (): Promise<void> => {
    const held = writable
    if (held === undefined) return
    await onWriter(held, async () => { await held.close() })
    writable = undefined
  }
  const writing = async (call: (held: WebWritable) => Promise<void>, sizeAfter: (size: number) => number): Promise<void> => {
    if (writable === undefined) {
      writable = await web.createWritable({ keepExistingData: true })
      written = await web.getFile().then(({ size }) => ({ size, mtimeMs: Date.now() }), () => undefined)
    }
    const held = writable
    await onWriter(held, async () => { await call(held) })
    if (written !== undefined) written = { size: sizeAfter(written.size), mtimeMs: Date.now() }
  }
  const file = async (): Promise<File> => {
    await commit()
    return await web.getFile()
  }

  return {
    id: `saved-${String(++serial)}`,
    name: web.name,
    closed,
    close: async () => { await inOrder(commit); finish() },
    read: async ({ position, length }) => await inOrder(async () => new Uint8Array(await (await file()).slice(position, position + length).arrayBuffer())),
    write: async ({ position, data }) => await inOrder(async () => {
      await writing(async (held) => { await held.write({ type: 'write', position, data }) }, (size) => Math.max(size, position + data.length))
      return data.length
    }),
    readable: () => { throw refuse('FileHandle.readable', 'unimplemented', 'a saved-to file has no stream form here; read it by position') },
    writable: () => { throw refuse('FileHandle.writable', 'unimplemented', 'a saved-to file has no stream form here; write it by position') },
    stat: async (): Promise<FileStat> => await inOrder(async () => {
      if (writable !== undefined && written !== undefined) return { ...written, isFile: true, isDirectory: false }
      const current = await file()
      return { size: current.size, isFile: true, isDirectory: false, mtimeMs: current.lastModified }
    }),
    truncate: async (length) => { await inOrder(async () => { await writing(async (held) => { await held.truncate(length) }, () => length) }) },
    sync: async () => { await inOrder(commit) }
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, index) => byte === b[index])

/**
 * A file held in memory whose every finished write (a `sync`, or a `close`) is handed to `download`, once for each
 * content: what a save dialog that answers at once writes to, where no file of the person's can be chosen.
 */
export function downloadedFileHandle (name: string, download: (name: string, bytes: Uint8Array) => void): FileHandle {
  let content = new Uint8Array(0)
  let written = false
  let handed: Uint8Array | undefined
  let mtimeMs = Date.now()
  let finish: () => void = () => {}
  const closed = new Promise<void>((resolve) => { finish = resolve })
  const changed = (): void => { written = true; mtimeMs = Date.now() }
  const commit = (): void => {
    if (!written || (handed !== undefined && sameBytes(handed, content))) return
    handed = content.slice()
    download(name, handed)
  }
  const resize = (length: number): void => {
    const next = new Uint8Array(length)
    next.set(content.subarray(0, length))
    content = next
  }

  return {
    id: `download-${String(++serial)}`,
    name,
    closed,
    close: async () => { commit(); finish() },
    read: async ({ position, length }) => content.slice(position, position + length),
    write: async ({ position, data }) => {
      if (position + data.length > content.length) resize(position + data.length)
      content.set(data, position)
      changed()
      return data.length
    },
    readable: () => { throw refuse('FileHandle.readable', 'unimplemented', 'a saved file has no stream form here; read it by position') },
    writable: () => { throw refuse('FileHandle.writable', 'unimplemented', 'a saved file has no stream form here; write it by position') },
    stat: async (): Promise<FileStat> => ({ size: content.length, isFile: true, isDirectory: false, mtimeMs }),
    truncate: async (length) => { resize(length); changed() },
    sync: async () => { commit() }
  }
}
