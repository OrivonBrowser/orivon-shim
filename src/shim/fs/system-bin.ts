// What `fs` answers for the programs the shim runs and their folders (../system-programs.ts): there to `stat`, `lstat`,
// `access`, `exists`, `realpath`, `readdir`, `open` and `readFile`, and read only, as they are to a normal user. They
// are answered before the confinement of paths.ts, so no `orivon.fs` call is made and the page's synchronous forms
// work without a channel. Each export answers `undefined` (or `false`) for every other path.

import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { programText, systemEntry, type SystemEntry } from '../system-programs.js'
import { fsError, pathText, type NodeFsError, type PathLike } from './errors.js'
import { direntNamed, direntOf, type NodeDirent } from './stats.js'
import { nameIn } from './entry-name.js'
import type { SyncFileHandleWire } from './sync-orivon.js'

type Found = Extract<SystemEntry, { kind: 'folder' | 'program' }>

const W_OK = 2

function entryOf (path: PathLike): SystemEntry | undefined {
  return systemEntry(pathText(path))
}

/** The entry at `path`, which is there: a name nothing is installed under fails as Node's call does. */
function found (path: PathLike, syscall: string): Found | undefined {
  const entry = entryOf(path)
  if (entry === undefined) return undefined
  if (entry.kind === 'missing') throw fsError('ENOENT', 'no such file or directory', syscall, pathText(path))
  if (entry.kind === 'notdir') throw fsError('ENOTDIR', 'not a directory', syscall, pathText(path))
  return entry as Found
}

const bytesOf = (name: string): Uint8Array => new TextEncoder().encode(programText(name))

function statOf (entry: Found): FileStat {
  const file = entry.kind === 'program'
  return { size: file ? bytesOf(entry.name).length : 4096, isFile: file, isDirectory: !file, mtimeMs: 0 }
}

/** `stat` and `lstat`: the answer and the path it is the answer of (stats.ts reads the mode from it). Times cannot be set. */
export function systemFound (path: PathLike, syscall: string): { stat: FileStat, identity: string } | undefined {
  const entry = found(path, syscall)
  if (entry === undefined) return undefined
  if (syscall === 'utime' || syscall === 'lutime') throw fsError('EACCES', 'permission denied', syscall, pathText(path))
  return { stat: statOf(entry), identity: entry.path }
}

/** `access`: readable and executable, never writable; a change of mode or owner is refused as to a user who is not the owner. */
export function systemAccess (path: PathLike, syscall: string, mode?: unknown): boolean {
  if (found(path, syscall) === undefined) return false
  if (/ch(mod|own)/.test(syscall)) throw fsError('EPERM', 'operation not permitted', syscall, pathText(path))
  if (typeof mode === 'number' && (mode & W_OK) !== 0) throw fsError('EACCES', 'permission denied', syscall, pathText(path))
  return true
}

export function systemExists (path: PathLike): boolean | undefined {
  let entry: SystemEntry | undefined
  try {
    entry = entryOf(path)
  } catch {
    return undefined
  }
  return entry === undefined ? undefined : entry.kind === 'folder' || entry.kind === 'program'
}

export function systemRealpath (path: PathLike): string | undefined {
  return found(path, 'lstat')?.path
}

/** `mkdir`: a folder that is there already, as Node answers one. Making anything else is refused by paths.ts. */
export function systemMkdir (path: PathLike, options: { recursive?: boolean } | undefined): boolean {
  const entry = entryOf(path)
  if (entry?.kind !== 'folder' && entry?.kind !== 'program') return false
  if (entry.kind === 'folder' && options?.recursive === true) return true
  throw fsError('EEXIST', 'file already exists', 'mkdir', pathText(path))
}

export function systemBytes (path: PathLike, syscall = 'open'): Uint8Array | undefined {
  const entry = found(path, syscall)
  if (entry === undefined) return undefined
  if (entry.kind === 'folder') throw fsError('EISDIR', 'illegal operation on a directory', 'read')
  return bytesOf(entry.name)
}

export function systemListing (path: PathLike, options: unknown, syscall: string): Array<string | Uint8Array | NodeDirent> | undefined {
  const entry = found(path, syscall)
  if (entry === undefined) return undefined
  if (entry.kind !== 'folder') throw fsError('ENOTDIR', 'not a directory', syscall, pathText(path))
  const given = typeof options === 'string' ? { encoding: options } : (options ?? {}) as { encoding?: string | null, withFileTypes?: boolean, recursive?: boolean }
  const encoding = given.encoding ?? 'utf8'
  if (given.withFileTypes !== true) return entry.names.map((name) => nameIn(name, encoding))
  const parent = typeof path === 'string' ? path : entry.path
  return entry.names.map((name) => {
    const child = systemEntry(`${entry.path}/${name}`) as Found
    return direntNamed(direntOf(name, parent, statOf(child)), nameIn(name, encoding), parent)
  })
}

/** An open program or folder, for the asynchronous and the synchronous descriptor calls; only reading flags open one. */
export function systemHandle (path: PathLike, flags: string): { asynchronous: FileHandle, blocking: SyncFileHandleWire, path: string } | undefined {
  const entry = entryOf(path)
  if (entry === undefined) return undefined
  const writes = flags !== 'r' && flags !== 'rs' && flags !== 'sr'
  if (writes) {
    if (entry.kind === 'folder') throw fsError('EISDIR', 'illegal operation on a directory', 'open', pathText(path))
    throw fsError('EACCES', 'permission denied', 'open', pathText(path))
  }
  const at = found(path, 'open') as Found
  const bytes = at.kind === 'program' ? bytesOf(at.name) : undefined
  const refuse = (): NodeFsError => fsError('EBADF', 'bad file descriptor', 'write')
  const wire: SyncFileHandleWire = {
    read: ({ position, length }) => {
      if (bytes === undefined) throw fsError('EISDIR', 'illegal operation on a directory', 'read')
      return bytes.slice(position, position + length)
    },
    write: () => { throw refuse() },
    stat: () => statOf(at),
    truncate: () => { throw fsError('EINVAL', 'invalid argument', 'ftruncate') },
    sync: () => {},
    close: () => {}
  }
  const asynchronous: FileHandle = {
    id: `system-program:${at.path}`,
    closed: new Promise(() => {}),
    close: async () => {},
    read: async (request) => wire.read(request),
    write: async () => wire.write({ position: 0, data: new Uint8Array(0) }),
    readable: ({ start = 0, end } = {}) => new ReadableStream<Uint8Array>({
      start (controller) {
        controller.enqueue(wire.read({ position: start, length: (end ?? bytes?.length ?? 0) - start }))
        controller.close()
      }
    }),
    writable: () => { throw refuse() },
    stat: async () => statOf(at),
    truncate: async () => wire.truncate(0),
    sync: async () => {}
  }
  return { asynchronous, blocking: wire, path: at.path }
}

/** The error a call that would change something there meets: what a normal user gets, `ENOENT` where there is nothing to change. */
export function systemRefusal (syscall: string, text: string): NodeFsError | undefined {
  const entry = systemEntry(text)
  if (entry === undefined) return undefined
  if (entry.kind === 'missing' && /^(unlink|rm|rmdir|rename|chmod|chown|lchown)$/.test(syscall)) {
    return fsError('ENOENT', 'no such file or directory', syscall, text)
  }
  if (/ch(mod|own)/.test(syscall)) return fsError('EPERM', 'operation not permitted', syscall, text)
  return fsError('EACCES', 'permission denied', syscall, text)
}
