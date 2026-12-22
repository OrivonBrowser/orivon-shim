// fs.openAsBlob: a Blob of a file's bytes. Node's Blob is backed by the file and reads it when the Blob is read;
// orivon.fs has no such handle, so the file is read when the call is made, in pieces each made a Blob (which the engine
// keeps outside the page's heap), and reading the Blob first checks that the file is as it was: a change of size or of
// modification time is Node's `NotReadableError` (README.md's Design notes).

import { codedError } from '../node-errors.js'
import { doStat } from './core.js'
import { doStatSync } from './core-sync.js'
import { openHandle } from './handle.js'
import { pickedPresenceSync } from './picked.js'
import { trySyncFs } from './sync-orivon.js'
import type { PathLike } from './errors.js'
import { validateObject, validateString, validatedPath } from './validators.js'

export interface OpenAsBlobOptions { type?: string }

const PIECE = 8 * 1024 * 1024
/** The size of the chunks a file-backed Blob's stream gives, as Node's does. */
const CHUNK = 64 * 1024

/** The failures that mean there is no file to open: Node names them as one, `Unable to open file as blob`. */
const NO_FILE = new Set(['ENOENT', 'ENOTDIR'])

function noFile (error: unknown): unknown {
  return NO_FILE.has((error as { code?: string }).code ?? '') ? codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Unable to open file as blob') : error
}

const unreadable = (): DOMException => new DOMException('The blob could not be read', 'NotReadableError')

/**
 * Node's `openAsBlob` Blob: every way of reading it asks `unchanged` first. The platform reads the bytes it holds where a
 * Blob is given to it (`fetch`, `FormData`, another `Blob`), without asking.
 */
class FileBlob extends Blob {
  readonly #unchanged: () => Promise<void>

  constructor (parts: BlobPart[], type: string, unchanged: () => Promise<void>) {
    super(parts, { type })
    this.#unchanged = unchanged
  }

  override async arrayBuffer (): Promise<ArrayBuffer> {
    await this.#unchanged()
    return await super.arrayBuffer()
  }

  override async text (): Promise<string> {
    await this.#unchanged()
    return await super.text()
  }

  override async bytes (): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await this.arrayBuffer())
  }

  override slice (start?: number, end?: number, type?: string): Blob {
    const part = super.slice(start, end, type)
    return new FileBlob([part], part.type, this.#unchanged)
  }

  override stream (): ReadableStream<Uint8Array<ArrayBuffer>> {
    let at = 0
    let first = true
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      type: 'bytes',
      pull: async (controller) => {
        if (first || at < this.size) await this.#unchanged()
        first = false
        if (at >= this.size) {
          controller.close()
          ;(controller as ReadableByteStreamController).byobRequest?.respond(0)
          return
        }
        const chunk = new Uint8Array(await super.slice(at, at + CHUNK).arrayBuffer())
        at += chunk.length
        controller.enqueue(chunk)
      }
    }) as ReadableStream<Uint8Array<ArrayBuffer>>
  }
}

// Node's answer is a `Blob`; a bundle reads the class's name.
Object.defineProperty(FileBlob, 'name', { value: 'Blob', configurable: true })

/**
 * `fs.openAsBlob(path[, options])`. The arguments are checked as Node checks them, before anything is read. A path with no
 * file is thrown from the call, as Node throws it, where the synchronous channel can tell; elsewhere the promise is
 * rejected. `options.type` is the Blob's type, kept as the browser's Blob keeps one (lower case, empty when it holds a
 * character outside printable ASCII).
 */
export function openAsBlob (path: PathLike, options: OpenAsBlobOptions = {}): Promise<Blob> {
  validateObject(options, 'options')
  const type = options.type || ''
  validateString(type, 'options.type')
  const checked = validatedPath(path)
  if (trySyncFs() !== undefined && pickedPresenceSync(checked) === undefined) {
    try {
      doStatSync(checked)
    } catch (error) {
      const failure = noFile(error)
      if (failure !== error) throw failure
    }
  }
  return read(checked, type)
}

async function read (path: PathLike, type: string): Promise<Blob> {
  let opened: { size: number, mtimeMs: number, isDirectory: () => boolean }
  try {
    opened = await doStat(path)
  } catch (error) {
    throw noFile(error)
  }
  // Node answers a Blob for a folder too, which fails when it is read.
  if (opened.isDirectory()) return new FileBlob([], type, async () => { throw unreadable() })
  const { size, mtimeMs } = opened
  const unchanged = async (): Promise<void> => {
    let now: { size: number, mtimeMs: number }
    try {
      now = await doStat(path)
    } catch {
      throw unreadable()
    }
    if (now.size !== size || now.mtimeMs !== mtimeMs) throw unreadable()
  }
  return new FileBlob(await piecesOf(path, size), type, unchanged)
}

/** The first `size` bytes of the file, a Blob for each piece read. */
async function piecesOf (path: PathLike, size: number): Promise<Blob[]> {
  const pieces: Blob[] = []
  if (size === 0) return pieces
  const handle = await openHandle(path, 'r')
  try {
    let at = 0
    while (at < size) {
      const buffer = new Uint8Array(Math.min(PIECE, size - at))
      let filled = 0
      while (filled < buffer.length) {
        const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, at + filled)
        if (bytesRead === 0) break
        filled += bytesRead
      }
      pieces.push(new Blob([buffer.subarray(0, filled)]))
      at += filled
      if (filled < buffer.length) break
    }
  } finally {
    await handle.close()
  }
  return pieces
}
