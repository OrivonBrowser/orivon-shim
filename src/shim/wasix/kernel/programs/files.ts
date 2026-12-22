// Where programs are looked for among the site's own files: the two questions the search asks of a file system, and an
// answer over `orivon.fs`. A path is absolute as a program writes it; `/` and `/orivon/app` name the same files, as
// the preopens of a spawned program do.

import { isRootPath, rootStat } from '../../../fs/root.js'
import { orivonCode, type WasiFs } from '../../../wasi/context.js'
import { PathError } from '../../../wasi/fds.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { isScript, isWasm } from './format.js'

const APP_ROOT = '/orivon/app'
/** As much of a file as Linux reads to tell what runs it. */
const HEAD_BYTES = 256

export interface ProgramStat {
  readonly kind: 'file' | 'directory' | 'other'
  readonly size: number
}

export interface ProgramFiles {
  /** Undefined where nothing is there; fails with NOTDIR where a part of the path is a file. */
  stat (path: string): Promise<ProgramStat | undefined>
  read (path: string): Promise<Uint8Array>
}

/** The path `orivon.fs` takes for a guest's absolute path. */
export function confined (path: string): string {
  const inside = path === APP_ROOT ? '' : path.startsWith(`${APP_ROOT}/`) ? path.slice(APP_ROOT.length + 1) : path.slice(1)
  return inside === '' ? '.' : inside
}

export function programFiles (fs: WasiFs): ProgramFiles {
  async function look (path: string): Promise<ProgramStat | undefined> {
    const name = confined(path)
    if (isRootPath(name)) return { kind: 'directory', size: rootStat().size }
    try {
      const found = await fs.stat(name)
      return { kind: found.isFile ? 'file' : found.isDirectory ? 'directory' : 'other', size: found.size }
    } catch (error) {
      // A file where a folder should be has no code of its own, only the platform's.
      const platform = (error as { platformCode?: unknown }).platformCode
      if (orivonCode(error) === 'notFound' || platform === 'ENOENT' || platform === 'ENOTDIR') return undefined
      throw error
    }
  }

  /** The whole file, refused from its first bytes when it is neither a module nor a script. */
  async function readNow (path: string): Promise<Uint8Array> {
    const handle = await fs.open(confined(path), 'r')
    try {
      const { size } = await handle.stat()
      if (size > LIMITS.programBytes) throw new PathError(E.NOEXEC)
      const head = await handle.read({ position: 0, length: Math.min(size, HEAD_BYTES) })
      if (!isWasm(head) && !isScript(head)) throw new PathError(E.NOEXEC)
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(size)
      } catch {
        throw new PathError(E.NOMEM)
      }
      let filled = 0
      while (filled < size) {
        const part = await handle.read({ position: filled, length: size - filled })
        if (part.length === 0) break
        bytes.set(part, filled)
        filled += part.length
      }
      return bytes.subarray(0, filled)
    } finally {
      await handle.close()
    }
  }

  /** The reads under way, so that many asking for one program hold it once. */
  const reading = new Map<string, Promise<Uint8Array>>()

  return {
    async stat (path) {
      const found = await look(path)
      if (found !== undefined) return found
      // Only a miss is asked about again: was one of the folders on the way a file?
      for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
        const parent = await look(path.slice(0, end))
        if (parent === undefined) continue
        if (parent.kind !== 'directory') throw new PathError(E.NOTDIR)
        break
      }
      return undefined
    },
    async read (path) {
      let found = reading.get(path)
      if (found === undefined) {
        found = readNow(path).finally(() => { reading.delete(path) })
        reading.set(path, found)
      }
      return await found
    }
  }
}
