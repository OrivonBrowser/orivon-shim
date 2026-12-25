// The app's files with what else a `spawn` gives its program from the site, as read-only files, and with the folders above
// them and the program's own folder there whether or not the app has made them.

import type { DirectoryEntry } from '../../contracts/fs-entries.js'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { OrivonError, OrivonErrorCode } from '../../contracts/errors.js'
import type { StoreFs } from '../fs/link-store.js'
import type { ServedFile } from './protocol.js'

const orivonError = (code: OrivonErrorCode, message: string): OrivonError => Object.assign(new Error(message), { name: 'OrivonError', code })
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

/** The files' paths and `folder` are from the root of the app's files; `folder` is `.` for the root itself. */
export function servedFilesFs (fs: StoreFs, files: readonly ServedFile[], folder: string): StoreFs {
  const served = new Map(files.map(({ path, bytes }) => [path, { bytes, stat: { size: bytes.length, isFile: true, isDirectory: false, mtimeMs: 0 } satisfies FileStat }]))
  const folders = new Set([...files.flatMap(({ path }) => above(path)), ...(folder === '.' ? [] : [...above(folder), folder])])
  const directory: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
  const children = (of: string): DirectoryEntry[] => [...served.keys(), ...folders].filter((path) => path !== '.' && above(path).at(-1) === of)
    .map((path) => ({ name: path.slice(path.lastIndexOf('/') + 1), isFile: served.has(path), isDirectory: !served.has(path) }))
  // A browser without it has the caller remove a folder in steps.
  const { rmdir } = fs as { readonly rmdir?: (path: string) => Promise<void> }
  const keep = (path: string): void => {
    if (served.has(path)) throw orivonError('denied', READ_ONLY)
  }
  return {
    stat: async (path) => {
      const file = served.get(path)
      if (file !== undefined) return file.stat
      return folders.has(path) ? await unlessMissing(fs.stat(path), directory) : await fs.stat(path)
    },
    readdir: (async (path: string, ...options: [{ kinds: true }]) => {
      if (!folders.has(path)) return await fs.readdir(path, ...options)
      const real = await unlessMissing<ReadonlyArray<string | DirectoryEntry>>(fs.readdir(path, ...options), [])
      const known = new Set(real.map((entry) => typeof entry === 'string' ? entry : entry.name))
      const added = children(path).filter(({ name }) => !known.has(name))
      return [...real, ...(options[0]?.kinds === true ? added : added.map(({ name }) => name))]
    }) as StoreFs['readdir'],
    open: async (path, flags) => {
      const file = served.get(path)
      if (file === undefined) return await fs.open(path, flags)
      if (flags !== 'r') keep(path)
      return fileOf(file.bytes, file.stat)
    },
    readFile: async (path) => served.get(path)?.bytes.slice() ?? await fs.readFile(path),
    writeFile: async (path, data) => { keep(path); await fs.writeFile(path, data) },
    mkdir: async (path, options) => { keep(path); await fs.mkdir(path, options) },
    rm: async (path, options) => { keep(path); await fs.rm(path, options) },
    rename: async (from, to) => { keep(from); keep(to); await fs.rename(from, to) },
    ...(typeof rmdir === 'function' ? { rmdir: async (path: string) => { keep(path); await rmdir.call(fs, path) } } : {})
  }
}
