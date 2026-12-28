// The app's files with what else a `spawn` gives its program from the site, as read-only files, and with the folders above
// them and the program's own folder there whether or not the app has made them. A program or a script among them may be
// run, as in the package of a Linux program.

import type { DirectoryEntry } from '../../contracts/fs-entries.js'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { OrivonError, OrivonErrorCode } from '../../contracts/errors.js'
import { diskName } from '../fs/disk-names.js'
import type { Serves, StoreFs } from '../fs/link-store.js'
import type { StatWithMode } from '../wasix/kernel/meta/record.js'
import { isScript, isWasm } from '../wasix/kernel/programs/format.js'
import { isShared } from '../wasix/shared-bytes.js'
import { LEAST_BYTES } from '../wasix/shared-reads.js'
import type { LaterFiles } from './later-files.js'
import type { LaterFile, ServedFile } from './protocol.js'

const orivonError = (code: OrivonErrorCode, message: string): OrivonError => Object.assign(new Error(message), { name: 'OrivonError', code })
/** When a shipped file was changed last: 1 January 1980, as archives made to be the same each time say. At 0 a program may take the file for missing. */
const SHIPPED_MS = Date.UTC(1980, 0, 1)
const READ_ONLY = 'a file the site serves a program is read-only'

/** `a/b/c` as `.`, `a`, `a/b`. */
function above (key: string): string[] {
  const parts = key.split('/')
  return ['.', ...parts.slice(1).map((_, at) => parts.slice(0, at + 1).join('/'))]
}

/** A copy where the bytes are a view of more: who takes a whole file may give it away, and a view of a pack is the pack. */
const owned = (bytes: Uint8Array): Uint8Array => bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()

interface Source {
  readonly stat: FileStat
  read (position: number, length: number): Promise<Uint8Array>
  close?: () => void
  /** Told when it is opened. */
  opened?: () => void
}

const held = (bytes: Uint8Array, stat: FileStat): Source => ({ stat, read: async (position, length) => bytes.slice(position, position + length) })

function fileOf ({ stat, read, close }: Source): FileHandle {
  let closed = false
  const refuse = async (): Promise<never> => { throw orivonError('denied', READ_ONLY) }
  return {
    id: 'served-file',
    closed: new Promise(() => {}),
    close: async () => {
      if (!closed) close?.()
      closed = true
    },
    read: async ({ position, length }) => await read(position, length),
    stat: async () => stat,
    sync: async () => {},
    write: refuse,
    truncate: refuse,
    readable: ({ start = 0, end = stat.size } = {}) => new ReadableStream({
      start: async (controller) => {
        if (end > start) controller.enqueue(owned(await read(start, end - start)))
        controller.close()
      }
    }),
    writable: () => new WritableStream({ write: refuse })
  }
}

async function unlessMissing<T> (work: Promise<T>, missing: T): Promise<T> {
  try {
    return await work
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'notFound') throw error
    return missing
  }
}

/** Files that are fetched when first opened, with who fetches them. */
export interface Later { readonly files: readonly LaterFile[], readonly fetched: LaterFiles }

const shipped = (size: number, runs: boolean, mtimeMs = SHIPPED_MS): StatWithMode =>
  ({ size, isFile: true, isDirectory: false, mtimeMs, mode: runs ? 0o755 : 0o644 })

const laterSource = (file: LaterFile, fetched: LaterFiles): Source => ({
  stat: shipped(file.size, file.executable === true, file.mtime),
  read: async (position, length) => await fetched.read(file, position, length),
  close: () => { fetched.closed(file) },
  opened: () => { fetched.opened(file) }
})

/** The files' paths and `folder` are from the root of the app's files, as the program names them; `folder` is `.` for the root itself. */
export function servedFilesFs (fs: StoreFs, files: readonly ServedFile[], from: string, later?: Later): StoreFs & Serves {
  // The kernel asks for each path under the name the disk has for it.
  const folder = diskName(from)
  const served = new Map<string, Source>(files.map(({ path, bytes }) => [diskName(path), held(bytes, shipped(bytes.length, isWasm(bytes) || isScript(bytes)))]))
  for (const file of later?.files ?? []) served.set(diskName(file.path), laterSource(file, (later as Later).fetched))
  const holding = new Set([...served.keys()].flatMap(above))
  const folders = new Set([...holding, ...(folder === '.' ? [] : [...above(folder), folder])])
  const directory: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: SHIPPED_MS }
  // What each folder holds of these, found once: a program may list thousands.
  const inside = new Map<string, DirectoryEntry[]>()
  for (const path of new Set([...served.keys(), ...folders])) {
    if (path === '.') continue
    const of = above(path).at(-1) as string
    let entries = inside.get(of)
    if (entries === undefined) inside.set(of, entries = [])
    entries.push({ name: path.slice(path.lastIndexOf('/') + 1), isFile: served.has(path), isDirectory: !served.has(path) })
  }
  const children = (of: string): DirectoryEntry[] => inside.get(of) ?? []
  const inShared = files.filter(({ bytes }) => isShared(bytes) && bytes.length >= LEAST_BYTES)
  const shared = inShared.length === 0 ? undefined : { files: inShared.map(({ bytes }) => bytes), places: new Map(inShared.map(({ path }, place) => [diskName(path), place])) }
  // A browser without it has the caller remove a folder in steps.
  const { rmdir } = fs as { readonly rmdir?: (path: string) => Promise<void> }
  const keep = (path: string): void => {
    if (served.has(path)) throw orivonError('denied', READ_ONLY)
  }
  /** A folder with shipped files in it stays: they would be left behind. */
  const stay = (path: string): void => {
    keep(path)
    if (holding.has(path)) throw orivonError('denied', 'the site serves files in this folder')
  }
  // What a site ships is as old at every run, folders too: a cache made of it, fontconfig's, stays good. A folder the app
  // has put something of its own in keeps the time of its last change.
  const holdsOnlyShipped = async (path: string): Promise<boolean> => {
    const names = new Set(children(path).map(({ name }) => name))
    return (await unlessMissing<ReadonlyArray<string>>(fs.readdir(path), [])).every((name) => names.has(name))
  }
  return {
    shared: () => shared,
    serves: (name) => {
      const path = diskName(name)
      return served.has(path) ? 'file' : holding.has(path) ? 'folder' : undefined
    },
    stat: async (path) => {
      const file = served.get(path)
      if (file !== undefined) return file.stat
      if (!folders.has(path)) return await fs.stat(path)
      const real = await unlessMissing(fs.stat(path), directory)
      if (!real.isDirectory) return directory
      return real !== directory && holding.has(path) && await holdsOnlyShipped(path) ? { ...real, mtimeMs: SHIPPED_MS } : real
    },
    readdir: (async (path: string, ...options: [{ kinds: true }]) => {
      if (!folders.has(path)) return await fs.readdir(path, ...options)
      const listed = unlessMissing<ReadonlyArray<string | DirectoryEntry>>(fs.readdir(path, ...options), [])
      const real = await listed.catch(async (error: unknown) => {
        // The app has a file of its own where the site serves a folder.
        if ((await fs.stat(path)).isDirectory) throw error
        return []
      })
      const added = children(path)
      const names = new Set(added.map(({ name }) => name))
      return [...real.filter((entry) => !names.has(typeof entry === 'string' ? entry : entry.name)), ...(options[0]?.kinds === true ? added : added.map(({ name }) => name))]
    }) as StoreFs['readdir'],
    open: async (path, flags) => {
      const file = served.get(path)
      if (file === undefined) {
        if (!folders.has(path)) return await fs.open(path, flags)
        // A folder the app has not made opens as one it has: a program that lists it may open it before it asks what it is, and
        // a refusal would be remembered for every later look.
        if (flags.includes('x')) throw Object.assign(orivonError('exists', 'the folder is there'), { platformCode: 'EEXIST' })
        if (flags !== 'r') throw Object.assign(orivonError('internal', 'a folder is not written to'), { platformCode: 'EISDIR' })
        const real = await unlessMissing<FileHandle | undefined>(fs.open(path, flags), undefined)
        if (real !== undefined && (await real.stat()).isDirectory) return real
        await real?.close()
        return fileOf(held(new Uint8Array(0), directory))
      }
      if (flags !== 'r') keep(path)
      file.opened?.()
      return fileOf(file)
    },
    readFile: async (path) => {
      const file = served.get(path)
      return file === undefined ? await fs.readFile(path) : owned(await file.read(0, file.stat.size))
    },
    writeFile: async (path, data) => { keep(path); await fs.writeFile(path, data) },
    mkdir: async (path, options) => { keep(path); await fs.mkdir(path, options) },
    rm: async (path, options) => { keep(path); await fs.rm(path, options) },
    rename: async (from, to) => { stay(from); stay(to); await fs.rename(from, to) },
    ...(typeof rmdir === 'function' ? { rmdir: async (path: string) => { keep(path); await rmdir.call(fs, path) } } : {})
  }
}
