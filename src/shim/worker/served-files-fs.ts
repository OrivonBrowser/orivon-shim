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
import type { ServedFile } from './protocol.js'

const orivonError = (code: OrivonErrorCode, message: string): OrivonError => Object.assign(new Error(message), { name: 'OrivonError', code })
/** When a shipped file was changed last: 1 January 1980, as archives made to be the same each time say. At 0 a program may take the file for missing. */
const SHIPPED_MS = Date.UTC(1980, 0, 1)
const READ_ONLY = 'a file the site serves a program is read-only'

/** `a/b/c` as `.`, `a`, `a/b`. */
function above (key: string): string[] {
  const parts = key.split('/')
  return ['.', ...parts.slice(1).map((_, at) => parts.slice(0, at + 1).join('/'))]
}

function fileOf (bytes: Uint8Array, stat: FileStat): FileHandle {
  const refuse = async (): Promise<never> => { throw orivonError('denied', READ_ONLY) }
  return {
    id: 'served-file',
    closed: new Promise(() => {}),
    close: async () => {},
    read: async ({ position, length }) => bytes.slice(position, position + length),
    stat: async () => stat,
    sync: async () => {},
    write: refuse,
    truncate: refuse,
    readable: ({ start = 0, end = bytes.length } = {}) => new ReadableStream({
      start: (controller) => {
        if (end > start) controller.enqueue(bytes.slice(start, end))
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

/** The files' paths and `folder` are from the root of the app's files, as the program names them; `folder` is `.` for the root itself. */
export function servedFilesFs (fs: StoreFs, given: readonly ServedFile[], from: string): StoreFs & Serves {
  // The kernel asks for each path under the name the disk has for it.
  const files = given.map(({ path, bytes }) => ({ path: diskName(path), bytes }))
  const folder = diskName(from)
  const served = new Map(files.map(({ path, bytes }) => {
    const mode = isWasm(bytes) || isScript(bytes) ? 0o755 : 0o644
    return [path, { bytes, stat: { size: bytes.length, isFile: true, isDirectory: false, mtimeMs: SHIPPED_MS, mode } satisfies StatWithMode }]
  }))
  const holding = new Set(files.flatMap(({ path }) => above(path)))
  const folders = new Set([...holding, ...(folder === '.' ? [] : [...above(folder), folder])])
  const directory: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: SHIPPED_MS }
  const children = (of: string): DirectoryEntry[] => [...served.keys(), ...folders].filter((path) => path !== '.' && above(path).at(-1) === of)
    .map((path) => ({ name: path.slice(path.lastIndexOf('/') + 1), isFile: served.has(path), isDirectory: !served.has(path) }))
  const inShared = files.filter(({ bytes }) => isShared(bytes) && bytes.length >= LEAST_BYTES)
  const shared = inShared.length === 0 ? undefined : { files: inShared.map(({ bytes }) => bytes), places: new Map(inShared.map(({ path }, place) => [path, place])) }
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
      return real.isDirectory ? real : directory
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
        // A folder the app has not made opens as one it has: a program that lists it may open it before it asks what it is.
        if (flags.includes('x')) throw Object.assign(orivonError('exists', 'the folder is there'), { platformCode: 'EEXIST' })
        if (flags !== 'r') throw Object.assign(orivonError('internal', 'a folder is not written to'), { platformCode: 'EISDIR' })
        const real = await unlessMissing<FileHandle | undefined>(fs.open(path, flags), undefined)
        if (real !== undefined && (await real.stat()).isDirectory) return real
        await real?.close()
        return fileOf(new Uint8Array(0), directory)
      }
      if (flags !== 'r') keep(path)
      return fileOf(file.bytes, file.stat)
    },
    readFile: async (path) => served.get(path)?.bytes.slice() ?? await fs.readFile(path),
    writeFile: async (path, data) => { keep(path); await fs.writeFile(path, data) },
    mkdir: async (path, options) => { keep(path); await fs.mkdir(path, options) },
    rm: async (path, options) => { keep(path); await fs.rm(path, options) },
    rename: async (from, to) => { stay(from); stay(to); await fs.rename(from, to) },
    ...(typeof rmdir === 'function' ? { rmdir: async (path: string) => { keep(path); await rmdir.call(fs, path) } } : {})
  }
}
