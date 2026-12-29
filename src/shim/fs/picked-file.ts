// The stand-in folder of a picked file, as Linux's document portal has it: the file the person picked, and whatever
// else a program makes beside it (picked-beside.ts). Nothing of the person's disk but that one file is reached.

import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { PickedEntry } from '../../shim-electron/picked-paths.js'
import { beside, Bytes, BESIDE_LIMITS, commit, copyOf, makeRoom, PERSON, type Beside } from './picked-beside.js'
import { isAppendFlag } from './cursor.js'
import { readable } from './open-files.js'
import { guarded, fsError } from './paths.js'
import { ownBytes } from './own-bytes.js'
import { progress } from './progress.js'
import { assertRootMkdirAllowed, assertRootOpenAllowed, rootDirectoryHandle, rootIsDirectoryError } from './root.js'
import type { PickedOps } from './picked.js'

/** The size one read asks of a handle at a time: a pick's `readFile`, and `FileHandle#readFile`. */
export const READ_CHUNK = 1024 * 1024

/** Reads one part of a pick as bytes, in chunks. */
async function readAll (handle: FileHandle): Promise<Uint8Array> {
  const size = (await guarded(async () => await handle.stat())).size
  const out = new Uint8Array(size)
  let at = 0
  while (at < size) {
    const bytes = await guarded(async () => await handle.read({ position: at, length: Math.min(READ_CHUNK, size - at) }))
    if (bytes.length === 0) return out.subarray(0, at)
    out.set(bytes, at)
    at += bytes.length
  }
  return out
}

async function writeAll (handle: FileHandle, data: Uint8Array): Promise<void> {
  for (let at = 0; at < data.length;) {
    const part = data.subarray(at, Math.min(at + READ_CHUNK, data.length))
    at += progress(await guarded(async () => await handle.write({ position: at, data: ownBytes(part) })), part.length)
  }
}

/** The append each picked file's handle is making, so that the next one asks where the file ends after it. */
const appending = new WeakMap<FileHandle, Promise<unknown>>()

async function atEnd (handle: FileHandle, data: Uint8Array): Promise<number> {
  const next = (appending.get(handle) ?? Promise.resolve()).then(async () => await handle.write({ position: (await handle.stat()).size, data: ownBytes(data) }))
  appending.set(handle, next.catch(() => {}))
  return await next
}

const badFile = (syscall: string): Error => fsError('EBADF', 'bad file descriptor', syscall)

/** A pick's file handle opened for one `fs.open`: closing it flushes (a save target commits there) and leaves the pick itself open. */
function sharedOpen (handle: FileHandle, flags: string): FileHandle {
  const writes = /[wa+]/.test(flags)
  // The pick's one handle knows nothing of this open's flags: what they refuse, and where an append goes, is said here.
  return {
    id: handle.id,
    closed: handle.closed,
    close: async () => { if (writes) await handle.sync() },
    read: async (opts) => {
      if (!readable(flags)) throw badFile('read')
      return await handle.read(opts)
    },
    write: async (opts) => {
      if (!writes) throw badFile('write')
      return await (isAppendFlag(flags) ? atEnd(handle, opts.data) : handle.write({ ...opts, data: ownBytes(opts.data) }))
    },
    // Asked only if a caller reaches for them.
    readable: (opts) => handle.readable(opts),
    writable: (opts) => handle.writable(opts),
    stat: async () => await handle.stat(),
    truncate: async (length) => {
      if (!writes) throw fsError('EINVAL', 'invalid argument', 'ftruncate')
      await handle.truncate(length)
    },
    sync: async () => { await handle.sync() }
  }
}

/** A handle that can be given up with nothing written, which a program that was ended leaves. */
export type Abandonable = FileHandle & { abandon?: () => Promise<void> }

/**
 * An open file of the folder's own bytes. Where they stand at the picked name, which was renamed away, a sync and a
 * close make them the person's file; from then on the calls go to that file.
 */
function ownOpen (folder: Beside, name: string, rel: string, person: FileHandle, bytes: Bytes, flags: string): Abandonable {
  const writes = /[wa+]/.test(flags)
  const save = async (): Promise<void> => {
    await folder.turn(async () => {
      if (writes && rel === name && folder.names.get(name) === bytes) await commit(folder, name, person, bytes)
      else await bytes.moved?.sync()
    })
  }
  const end = async (): Promise<number> => bytes.moved === undefined ? bytes.size : (await bytes.moved.stat()).size
  return {
    id: person.id,
    closed: person.closed,
    close: save,
    abandon: async () => {},
    read: async ({ position, length }) => {
      if (!readable(flags)) throw badFile('read')
      return bytes.moved === undefined ? bytes.read(position, length) : await bytes.moved.read({ position, length })
    },
    write: async ({ position, data }) => {
      if (!writes) throw badFile('write')
      return await folder.turn(async () => {
        const at = isAppendFlag(flags) ? await end() : position
        return bytes.moved === undefined ? bytes.write(at, data) : await bytes.moved.write({ position: at, data: ownBytes(data) })
      })
    },
    stat: async () => bytes.moved === undefined ? bytes.stat() : await bytes.moved.stat(),
    truncate: async (length) => {
      if (!writes) throw fsError('EINVAL', 'invalid argument', 'ftruncate')
      await folder.turn(async () => {
        if (bytes.moved === undefined) bytes.truncate(length)
        else await bytes.moved.truncate(length)
      })
    },
    sync: save,
    readable: () => { throw fsError('ENOSYS', 'a file beside a picked one has no stream form', 'open') },
    writable: () => { throw fsError('ENOSYS', 'a file beside a picked one has no stream form', 'open') }
  }
}

export function fileOps (entry: Extract<PickedEntry, { kind: 'file' }>): PickedOps {
  const { handle, name } = entry
  const folder = beside(entry.id, name)
  const folderOnly = (syscall: string, rel: string): Error =>
    fsError('EACCES', "permission denied (a picked file's folder holds files only)", syscall, rel)
  const missing = (syscall: string, rel: string): Error => fsError('ENOENT', 'no such file or directory', syscall, rel)
  /** A name a file of the folder may have. */
  const named = (syscall: string, rel: string): void => {
    if (rel.includes('/')) throw missing(syscall, rel)
    if (rel.length > 255) throw fsError('ENAMETOOLONG', 'name too long', syscall, rel)
  }
  const folderOf = (file: FileStat): FileStat => ({ size: 0, isFile: false, isDirectory: true, mtimeMs: file.mtimeMs })
  const statOf = async (rel: string, ask: (run: () => Promise<FileStat>) => Promise<FileStat>): Promise<FileStat> => {
    if (rel === '') return folderOf(await ask(async () => await handle.stat()))
    const node = folder.names.get(rel)
    if (node === undefined) throw missing('stat', rel)
    return node === PERSON ? await ask(async () => await handle.stat()) : node.stat()
  }
  /** `rel`'s own bytes, taking a copy of the person's file first where it showed that. */
  const ownBytes = async (rel: string, syscall: string): Promise<Bytes> => {
    const node = folder.names.get(rel)
    if (node !== PERSON) return node as Bytes
    const { size } = await guarded(async () => await handle.stat())
    if (size > BESIDE_LIMITS.keep) throw fsError('EPERM', 'operation not permitted (too large to hold a second time)', syscall, rel)
    const copy = await copyOf(handle, size)
    folder.names.set(rel, copy)
    return copy
  }
  /** `source` comes to the name `to`: onto the picked one, it is saved. */
  const place = async (source: Bytes, to: string): Promise<void> => {
    if (to === name) await commit(folder, name, handle, source)
    else folder.names.set(to, source)
  }

  return {
    stat: async (rel) => await statOf(rel, async (run) => await guarded(run)),
    entryStat: async (rel) => await statOf(rel, async (run) => await run()),
    readdir: async (rel, syscall = 'scandir') => {
      if (rel === '') return [...folder.names.keys()]
      throw folder.names.has(rel) ? fsError('ENOTDIR', 'not a directory', syscall, rel) : missing(syscall, rel)
    },
    mkdir: async (rel, opts) => {
      if (rel === '') { assertRootMkdirAllowed(opts); return }
      if (folder.names.has(rel)) throw fsError('EEXIST', 'file already exists', 'mkdir', rel)
      throw folderOnly('mkdir', rel)
    },
    rm: async (rel) => {
      await folder.turn(async () => {
        const node = folder.names.get(rel)
        if (rel === '' || (rel === name && node === PERSON)) throw fsError('EACCES', 'permission denied (a picked file cannot be removed from here: write it empty instead)', 'rm', rel)
        if (node === undefined) throw missing('rm', rel)
        folder.names.delete(rel)
        if (node !== PERSON && ![...folder.names.values()].includes(node)) node.drop()
      })
    },
    rename: async (from, to) => {
      if (from === '' || to === '') throw fsError('EACCES', 'permission denied (a picked file\'s folder cannot be moved)', 'rename', from)
      await folder.turn(async () => {
        const node = folder.names.get(from)
        if (node === undefined) throw missing('rename', from)
        named('rename', to)
        const there = folder.names.get(to)
        // One file under both names: rename(2) leaves both.
        if (from === to || there === node) return
        makeRoom(folder, to, 'rename')
        if (node === PERSON) folder.names.set(to, PERSON)
        else await place(node, to)
        folder.names.delete(from)
        if (there !== undefined && there !== PERSON && ![...folder.names.values()].includes(there)) there.drop()
      })
    },
    link: async (from, to) => {
      await folder.turn(async () => {
        const node = folder.names.get(from)
        if (node === undefined) throw missing('link', from)
        named('link', to)
        if (folder.names.has(to)) throw fsError('EEXIST', 'file already exists', 'link', to)
        makeRoom(folder, to, 'link')
        // A second name of the person's file is a copy of it as it is now: what is saved later is not in it.
        if (node !== PERSON) return await place(node, to)
        const { size } = await guarded(async () => await handle.stat())
        if (size > BESIDE_LIMITS.keep) throw fsError('EPERM', 'operation not permitted (too large to hold a second time)', 'link', to)
        await place(await copyOf(handle, size), to)
      })
    },
    readFile: async (rel) => {
      if (rel === '') rootIsDirectoryError('read')
      const node = folder.names.get(rel)
      if (node === undefined) throw missing('open', rel)
      return node === PERSON ? await readAll(handle) : node.read(0, node.size)
    },
    writeFile: async (rel, data) => {
      if (rel === '') rootIsDirectoryError('open')
      named('open', rel)
      await folder.turn(async () => {
        if (rel === name && folder.names.get(name) === PERSON) {
          await guarded(async () => { await handle.truncate(0) })
          await writeAll(handle, data)
          await guarded(async () => { await handle.sync() })
          return
        }
        makeRoom(folder, rel, 'open')
        if (!folder.names.has(rel)) folder.names.set(rel, new Bytes())
        const bytes = await ownBytes(rel, 'open')
        bytes.truncate(0)
        bytes.write(0, data)
        if (rel === name) await commit(folder, name, handle, bytes)
      })
    },
    open: async (rel, flags) => {
      if (rel === '') { assertRootOpenAllowed(flags); return rootDirectoryHandle() }
      named('open', rel)
      return await folder.turn(async () => {
        const creates = /^[wax]/.test(flags)
        let node = folder.names.get(rel)
        if (node === undefined && !creates) throw missing('open', rel)
        if (node !== undefined && flags.includes('x')) throw fsError('EEXIST', 'file already exists', 'open', rel)
        if (node === PERSON && rel === name) {
          if (flags.startsWith('w')) await guarded(async () => { await handle.truncate(0) })
          return sharedOpen(handle, flags)
        }
        makeRoom(folder, rel, 'open')
        if (node === undefined) folder.names.set(rel, node = new Bytes())
        // Writing under another name than the picked one leaves the person's file as it is.
        const bytes = node === PERSON
          ? (/[wa+]/.test(flags) ? await ownBytes(rel, 'open') : undefined)
          : node
        if (bytes === undefined) return sharedOpen(handle, flags)
        if (flags.startsWith('w')) bytes.truncate(0)
        return ownOpen(folder, name, rel, handle, bytes, flags)
      })
    }
  }
}
