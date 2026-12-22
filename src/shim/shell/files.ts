// The shell's view of the app's files: just-bash's `IFileSystem` over the shim's `fs/promises`, so a redirect or `rm`
// in a command is seen by the program's own `fs` and the other way round. Paths are the app's: one under the virtual
// root is the app's file, and one outside it fails as it does in `fs` (EACCES). `/dev/null` is the one device.

import { Buffer } from 'buffer'
import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'

const NULL_DEVICE = '/dev/null'
const DEVICE_STATS = { isFile: false, isDirectory: false, isSymbolicLink: false, mode: 0o020666, size: 0, mtime: new Date(0) }

type Content = string | Uint8Array
type Options = BufferEncoding | { encoding?: BufferEncoding | null, recursive?: boolean, force?: boolean } | null | undefined

interface Stats { isFile: () => boolean, isDirectory: () => boolean, isSymbolicLink: () => boolean, mode: number, size: number, mtime: Date, dev?: number, ino?: number }

function encodingOf (options: Options): BufferEncoding {
  return (typeof options === 'string' ? options : options?.encoding) ?? 'utf8'
}

function bytes (content: Content, options: Options): Buffer {
  return typeof content === 'string' ? Buffer.from(content, encodingOf(options)) : Buffer.from(content.buffer, content.byteOffset, content.byteLength)
}

function statsOf (stats: Stats): typeof DEVICE_STATS & { dev?: number, ino?: number } {
  return {
    isFile: stats.isFile(), isDirectory: stats.isDirectory(), isSymbolicLink: stats.isSymbolicLink(),
    mode: stats.mode, size: stats.size, mtime: stats.mtime,
    ...(stats.dev === undefined || stats.ino === undefined ? {} : { dev: stats.dev, ino: stats.ino })
  }
}

/** The script `source` is about to read, and how its loops are paced. */
export interface Sourced { pending: string | undefined, pace: (text: string) => string }

export function shellFiles (sourced?: Sourced): object {
  const stat = async (path: string): Promise<typeof DEVICE_STATS> => path === NULL_DEVICE ? DEVICE_STATS : statsOf(await fsp.stat(path) as unknown as Stats)
  return {
    async readFile (path: string, options?: Options): Promise<string> {
      const text = path === NULL_DEVICE ? '' : (await fsp.readFile(path) as Buffer).toString(encodingOf(options))
      if (sourced?.pending === undefined || !path.endsWith(sourced.pending.replace(/^.*\//, ''))) return text
      sourced.pending = undefined
      return sourced.pace(text)
    },
    async readFileBuffer (path: string): Promise<Uint8Array> {
      return path === NULL_DEVICE ? new Uint8Array(0) : new Uint8Array(await fsp.readFile(path) as Buffer)
    },
    async writeFile (path: string, content: Content, options?: Options): Promise<void> {
      if (path !== NULL_DEVICE) await fsp.writeFile(path, bytes(content, options))
    },
    async appendFile (path: string, content: Content, options?: Options): Promise<void> {
      if (path !== NULL_DEVICE) await fsp.appendFile(path, bytes(content, options))
    },
    async exists (path: string): Promise<boolean> {
      try {
        await stat(path)
        return true
      } catch {
        return false
      }
    },
    stat,
    async lstat (path: string): Promise<typeof DEVICE_STATS> {
      return path === NULL_DEVICE ? DEVICE_STATS : statsOf(await fsp.lstat(path) as unknown as Stats)
    },
    async mkdir (path: string, options?: { recursive?: boolean }): Promise<void> {
      await fsp.mkdir(path, { recursive: options?.recursive === true })
    },
    async readdir (path: string): Promise<string[]> {
      return (await fsp.readdir(path) as string[]).sort()
    },
    async readdirWithFileTypes (path: string) {
      const entries = await fsp.readdir(path, { withFileTypes: true }) as unknown as Array<Stats & { name: string }>
      return entries
        .map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory(), isSymbolicLink: entry.isSymbolicLink() }))
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    },
    async rm (path: string, options?: { recursive?: boolean, force?: boolean }): Promise<void> {
      // The engine's `rmdir` removes an empty folder through this, which `fs.rm` refuses without `recursive`.
      if (options?.recursive !== true && await fsp.lstat(path).then((stats) => (stats as unknown as Stats).isDirectory(), () => false)) {
        await fsp.rmdir(path)
        return
      }
      await fsp.rm(path, { recursive: options?.recursive === true, force: options?.force === true })
    },
    async cp (from: string, to: string, options?: { recursive?: boolean }): Promise<void> {
      await fsp.cp(from, to, { recursive: options?.recursive === true })
    },
    async mv (from: string, to: string): Promise<void> {
      await fsp.rename(from, to)
    },
    resolvePath (base: string, path: string): string {
      return resolve(base, path)
    },
    getAllPaths (): string[] {
      return []
    },
    async chmod (path: string, mode: number): Promise<void> {
      await fsp.chmod(path, mode)
    },
    async symlink (target: string, path: string): Promise<void> {
      await fsp.symlink(target, path)
    },
    async link (existing: string, path: string): Promise<void> {
      await fsp.link(existing, path)
    },
    async readlink (path: string): Promise<string> {
      return await fsp.readlink(path) as string
    },
    async realpath (path: string): Promise<string> {
      return path === NULL_DEVICE ? path : await fsp.realpath(path) as string
    },
    async utimes (path: string, atime: Date, mtime: Date): Promise<void> {
      await fsp.utimes(path, atime, mtime)
    }
  }
}
