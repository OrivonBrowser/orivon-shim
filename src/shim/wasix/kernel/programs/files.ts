// Where programs are looked for among the files a program sees: the two questions the search asks of them. A path is
// absolute as a program writes it, and goes the way the program's own would: links, `/tmp`, `/dev/shm`, `/dev/fd/N`.

import { allows, MAY } from '../meta/access.js'
import { PathError } from '../../../wasi/fds.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { isScript, isWasm } from './format.js'
import type { Call, Kernel, OpenFile } from '../types.js'
import { isErrno } from '../vfs/errno.js'
import { Filetypes, type FullFilestat } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { openPath } from '../vfs/open.js'
import { Right } from '../vfs/positioned.js'

const APP_ROOT = '/orivon/app'
/** As much of a file as Linux reads to tell what runs it. */
const HEAD_BYTES = 256
const PIECE_BYTES = 1 << 22
/** Longer than the coarsest times a file system keeps: two writes further apart have two times. */
const SETTLED_MS = 2500

export interface ProgramStat {
  readonly kind: 'file' | 'directory' | 'other'
  readonly size: number
  /** Whether its mode lets the program run it. */
  readonly executable: boolean
  /** Its bytes, where the kernel has them in hand. */
  readonly whole?: (() => Uint8Array) | undefined
  /** The same for as long as nobody wrote the file; undefined where it was written so lately that a next write may bear the same time. */
  readonly version: string | undefined
}

export interface ProgramFiles {
  /** Undefined where nothing is there; fails with NOTDIR where a part of the path is a file. */
  stat (path: string, call: Call | undefined): Promise<ProgramStat | undefined>
  read (path: string, call: Call | undefined): Promise<Uint8Array>
}

/** The path `orivon.fs` and the site's server take for a guest's absolute path. */
export function confined (path: string): string {
  const inside = path === APP_ROOT ? '' : path.startsWith(`${APP_ROOT}/`) ? path.slice(APP_ROOT.length + 1) : path.slice(1)
  return inside === '' ? '.' : inside
}

/** Under /dev and /proc a path names what the asker holds, so only the asker reads it. */
const ofTheAsker = (path: string): boolean => path.startsWith('/dev/') || path.startsWith('/proc/')

function versionOf ({ dev, ino, size, mtimNs, ctimNs }: FullFilestat): string | undefined {
  const written = ctimNs === undefined || mtimNs > ctimNs ? mtimNs : ctimNs
  return written > BigInt(Date.now() - SETTLED_MS) * 1_000_000n ? undefined : [dev, ino, size, mtimNs, ctimNs].join(' ')
}

interface Readable extends OpenFile {
  size (): Promise<number>
  readAt (offset: number, max: number): Promise<Uint8Array>
}

export function programFiles (kernel: Kernel): ProgramFiles {
  const vfs = vfsFor(kernel)
  /** Undefined where nothing is stored at `path`. */
  async function look (path: string, call: Call | undefined): Promise<ProgramStat | undefined> {
    try {
      const found = await vfs.stat('/', path, true, call, true)
      const kind = found.filetype === Filetypes.REGULAR_FILE ? 'file' : found.filetype === Filetypes.DIRECTORY ? 'directory' : 'other'
      return { kind, size: Number(found.size), executable: allows(found, MAY.EXEC), whole: found.whole, version: ofTheAsker(path) ? undefined : versionOf(found) }
    } catch (error) {
      // A file where a folder should be has no code of its own, only the platform's.
      const platform = (error as { platformCode?: unknown }).platformCode
      if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR') || platform === 'ENOTDIR') return undefined
      throw error
    }
  }

  /** The whole file, refused from its first bytes when it is neither a module nor a script. */
  async function readNow (path: string, call: Call | undefined): Promise<Uint8Array> {
    const file = await openPath(vfs, call, { base: '/', path, follow: true, oflags: 0, rights: Right.FD_READ, fdflags: 0 })
    // `/dev/fd/N` is the descriptor's own file, which stays open.
    const held = call !== undefined && [...call.fds.entries()].some(([, descriptor]) => descriptor.file === file)
    try {
      if (file.kind !== 'file') throw new PathError(E.ACCES)
      const readable = file as Readable
      const size = await readable.size()
      if (size > LIMITS.programBytes) throw new PathError(E.NOEXEC)
      const head = await readable.readAt(0, Math.min(size, HEAD_BYTES))
      if (!isWasm(head) && !isScript(head)) throw new PathError(E.NOEXEC)
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(size)
      } catch {
        throw new PathError(E.NOMEM)
      }
      let filled = 0
      while (filled < size) {
        // Piece by piece: a read of the whole would be gathered in one more buffer of its size.
        const part = await readable.readAt(filled, Math.min(size - filled, PIECE_BYTES))
        if (part.length === 0) break
        bytes.set(part, filled)
        filled += part.length
      }
      return bytes.subarray(0, filled)
    } finally {
      if (!held) await file.release()
    }
  }

  /** The reads under way, so that many asking for one program hold it once. */
  const reading = new Map<string, Promise<Uint8Array>>()

  return {
    async stat (path, call) {
      const found = await look(path, call)
      if (found !== undefined) return found
      // Only a miss is asked about again: was one of the folders on the way a file?
      for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
        const parent = await look(path.slice(0, end), call)
        if (parent === undefined) continue
        if (parent.kind !== 'directory') throw new PathError(E.NOTDIR)
        break
      }
      return undefined
    },
    async read (path, call) {
      if (ofTheAsker(path)) return await readNow(path, call)
      let found = reading.get(path)
      if (found === undefined) {
        found = readNow(path, call).finally(() => { reading.delete(path) })
        reading.set(path, found)
      }
      return await found
    }
  }
}
