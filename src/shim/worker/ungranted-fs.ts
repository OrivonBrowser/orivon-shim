// The files of a site that was given no files permission, as its programs see them: an empty folder that nothing can be made in. A Linux
// program looks at paths that are no file of the site's (`/proc/self/exe`, `/etc/passwd`, `/dev/shm`) and at settings that may be missing,
// and goes on; what the browser refuses is the site's own files, and every path asks after those first.

import type { OrivonError } from '../../contracts/errors.js'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { StoreFs } from '../fs/link-store.js'

const isDenied = (error: unknown): boolean => (error as { code?: unknown } | undefined)?.code === 'denied'
const missing = (path: string): OrivonError => Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { name: 'OrivonError' as const, code: 'notFound' as const, platformCode: 'ENOENT' })
/** The root as such a site sees it. `barred` says nothing is made, renamed or removed there (../wasix/kernel/vfs/barred.ts). */
const EMPTY: FileStat & { readonly barred: true } = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0, barred: true }

/** A name no site has. An older browser refuses the root itself to every site, so what tells whether this one may read any file is an ordinary name. */
const ANY_NAME = '.orivon-any'

/** `fs`, whose refusals stand wherever the site may read any file at all, which is asked at a refusal. */
export function ungrantedAsEmpty (fs: StoreFs): StoreFs {
  let told = false
  const looks = async <T>(path: string, run: () => Promise<T>, root: () => T): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (!isDenied(error)) throw error
      const holds = await fs.stat(ANY_NAME).then(() => true, (refused: unknown) => !isDenied(refused))
      if (holds) throw error
      if (!told) console.warn('orivon WASIX host: this site has no files permission, so its programs see its folder empty and can make nothing in it. Ask for `fs` in the manifest to give them one.')
      told = true
      if (path === '.') return root()
      throw missing(path)
    }
  }
  const reads: Pick<StoreFs, 'stat' | 'readdir' | 'readFile' | 'open'> = {
    stat: async (path) => await looks(path, async () => await fs.stat(path), () => EMPTY),
    readdir: (async (path: string, ...how: []) => await looks<readonly unknown[]>(path, async () => await fs.readdir(path, ...how), () => [])) as StoreFs['readdir'],
    readFile: async (path) => await looks(path, async () => await fs.readFile(path), () => { throw missing(path) }),
    // A file that is asked to be made is refused as it was.
    open: async (path, flags): Promise<FileHandle> => flags === undefined || flags.startsWith('r')
      ? await looks(path, async () => await fs.open(path, flags), () => { throw missing(path) })
      : await fs.open(path, flags)
  }
  return new Proxy(fs, { get: (target, member) => Object.hasOwn(reads, member) ? reads[member as keyof typeof reads] : Reflect.get(target, member) as unknown })
}
