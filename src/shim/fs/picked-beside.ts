// What a picked file's folder holds (picked-file.ts). The person gave one file, so every other name in its folder lives
// here, in the page's memory, and never on their disk. A name either shows the person's file or holds bytes of its own;
// bytes that take the picked name are written through the pick's handle, whole or not at all. That is how a program that
// saves safely (a temporary file, then a rename over) saves, and how one that renames a backup aside does.

import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { guarded, fsError } from './paths.js'
import { ownBytes } from './own-bytes.js'
import { progress } from './progress.js'

const CHUNK = 1024 * 1024
export const BESIDE_LIMITS = {
  /** Names in one pick's folder, and bytes of all of a page's folders together. */
  names: 256,
  bytes: 1024 * 1024 * 1024,
  /** The largest file of the person's that is held a second time: to put it back after a failed save, or as a backup. */
  keep: 100 * 1024 * 1024
}

/** The name shows the person's own file. */
export const PERSON = 'person'
export type Node = typeof PERSON | Bytes

let held = 0

/** A file of the folder, in chunks so that it grows without ever being copied whole. */
export class Bytes {
  size = 0
  mtimeMs = Date.now()
  /** Set once these bytes became the person's file: what has them open goes on there. */
  moved: FileHandle | undefined
  #chunks: Uint8Array[] = []

  write (position: number, data: Uint8Array): number {
    this.#grow(position + data.length)
    for (let done = 0; done < data.length;) {
      const at = position + done
      const chunk = this.#chunks[Math.floor(at / CHUNK)] as Uint8Array
      const n = Math.min(data.length - done, CHUNK - at % CHUNK)
      chunk.set(data.subarray(done, done + n), at % CHUNK)
      done += n
    }
    this.size = Math.max(this.size, position + data.length)
    this.mtimeMs = Date.now()
    return data.length
  }

  read (position: number, length: number): Uint8Array {
    const out = new Uint8Array(Math.max(0, Math.min(length, this.size - position)))
    for (let done = 0; done < out.length;) {
      const at = position + done
      const n = Math.min(out.length - done, CHUNK - at % CHUNK)
      out.set((this.#chunks[Math.floor(at / CHUNK)] as Uint8Array).subarray(at % CHUNK, at % CHUNK + n), done)
      done += n
    }
    return out
  }

  truncate (length: number): void {
    if (length > this.size) this.#grow(length)
    else {
      const keep = Math.ceil(length / CHUNK)
      held -= (this.#chunks.length - keep) * CHUNK
      this.#chunks.length = keep
      // What is grown again reads as zeros.
      if (length % CHUNK !== 0) this.#chunks[keep - 1]?.fill(0, length % CHUNK)
    }
    this.size = length
    this.mtimeMs = Date.now()
  }

  drop (): void {
    held -= this.#chunks.length * CHUNK
    this.#chunks = []
    this.size = 0
  }

  #grow (length: number): void {
    const more = Math.ceil(length / CHUNK) - this.#chunks.length
    if (more <= 0) return
    if (held + more * CHUNK > BESIDE_LIMITS.bytes) throw fsError('ENOSPC', 'no space left on device', 'write')
    held += more * CHUNK
    for (let i = 0; i < more; i++) this.#chunks.push(new Uint8Array(CHUNK))
  }

  stat (): FileStat {
    return { size: this.size, isFile: true, isDirectory: false, mtimeMs: this.mtimeMs }
  }
}

export interface Beside {
  /** Every name in the folder; the picked one is missing while it is free. */
  readonly names: Map<string, Node>
  /** One change of names, or of the person's file, at a time: two programs may save at once. */
  turn: <T>(run: () => Promise<T>) => Promise<T>
  /** The programs that have used this folder: it goes with the last. */
  readonly holders: Set<object>
}

const folders = new Map<string, Beside>()

export function beside (id: string, name: string): Beside {
  let found = folders.get(id)
  if (found === undefined) {
    let last: Promise<unknown> = Promise.resolve()
    found = {
      names: new Map([[name, PERSON]]),
      turn: async (run) => {
        const next = last.then(run)
        last = next.catch(() => {})
        return await next
      },
      holders: new Set()
    }
    folders.set(id, found)
  }
  return found
}

export function holdBeside (id: string, holder: object): void {
  folders.get(id)?.holders.add(holder)
}

/** A program has ended: a folder that no program has any more is emptied. */
export function letGoBeside (holder: object): void {
  for (const [id, folder] of folders) {
    if (!folder.holders.delete(holder) || folder.holders.size > 0) continue
    for (const node of folder.names.values()) if (node !== PERSON) node.drop()
    folders.delete(id)
  }
}

export function makeRoom (folder: Beside, name: string, syscall: string): void {
  if (!folder.names.has(name) && folder.names.size >= BESIDE_LIMITS.names) throw fsError('ENOSPC', 'no space left on device', syscall, name)
}

export async function copyOf (handle: FileHandle, size: number): Promise<Bytes> {
  const bytes = new Bytes()
  try {
    while (bytes.size < size) {
      const part = await guarded(async () => await handle.read({ position: bytes.size, length: Math.min(CHUNK, size - bytes.size) }))
      if (part.length === 0) break
      bytes.write(bytes.size, part)
    }
  } catch (error) {
    bytes.drop()
    throw error
  }
  return bytes
}

async function put (handle: FileHandle, bytes: Bytes, from: number, to: number): Promise<void> {
  for (let at = from; at < to;) {
    const part = bytes.read(at, Math.min(CHUNK, to - at))
    at += progress(await guarded(async () => await handle.write({ position: at, data: ownBytes(part) })), part.length)
  }
}

/** How a save that did not happen reads to the program. */
function saveError (error: unknown, name: string): Error {
  const { code, orivonCode, platformCode, message } = error as { code?: string, orivonCode?: string, platformCode?: string, message?: string }
  if ([code, orivonCode].some((each) => each === 'revoked' || each === 'closed')) return fsError('EIO', 'i/o error', 'rename', name)
  if (platformCode === 'ENOSPC' || code === 'ENOSPC' || code === 'limit' || /quota/i.test(message ?? '')) return fsError('ENOSPC', 'no space left on device', 'rename', name)
  if (code === 'EROFS') return fsError('EROFS', 'read-only file system', 'rename', name)
  if (code === 'EACCES' || code === 'EPERM' || code === 'denied') return fsError('EACCES', 'permission denied', 'rename', name)
  return fsError('EIO', `i/o error (${message ?? 'the save failed'})`, 'rename', name)
}

/**
 * Makes `source` the content of the person's file. New room is taken past the old end first, so that a full disk is met
 * before a byte of the old content changes; a later failure writes the old content back, where it is small enough to hold.
 * Another name that showed the file keeps the old content, as after a rename over one of its names.
 */
export async function commit (folder: Beside, name: string, person: FileHandle, source: Bytes): Promise<void> {
  let old: Bytes | undefined
  try {
    const { size } = await guarded(async () => await person.stat())
    if (size <= BESIDE_LIMITS.keep) old = await copyOf(person, size)
    const end = source.size
    try {
      await put(person, source, Math.min(size, end), end)
      await put(person, source, 0, Math.min(size, end))
      if (end < size) await guarded(async () => { await person.truncate(end) })
      await guarded(async () => { await person.sync() })
    } catch (error) {
      try {
        if (old !== undefined) await put(person, old, 0, old.size)
        await guarded(async () => { await person.truncate(size) })
        await guarded(async () => { await person.sync() })
      } catch {
        // The pick no longer answers; what it took of the save is what the browser kept.
      }
      throw error
    }
  } catch (error) {
    old?.drop()
    throw saveError(error, name)
  }
  let kept = false
  for (const [other, node] of folder.names) {
    if (node === source) folder.names.delete(other)
    else if (node === PERSON && other !== name) {
      if (old === undefined) folder.names.delete(other)
      else {
        folder.names.set(other, old)
        kept = true
      }
    }
  }
  if (!kept) old?.drop()
  folder.names.set(name, PERSON)
  source.moved = person
  source.drop()
}
