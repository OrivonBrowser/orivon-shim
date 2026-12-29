// A folder the person picked keeps the rules of its disk: where `A` and `a` are one name there, either reads the file. But a
// program built for Linux that writes `readme` means another file than the `Readme` that is there, and the person would
// lose it without a word: such a write or rename is refused as EEXIST, naming the file, and one that removes or moves
// `readme` finds nothing. Nothing is asked on Linux.

import { meetingKey } from '../shim/fs/case-names.js'
import { mayFoldNames } from '../shim/fs/host-system.js'
import type { DirectoryHandle } from '../contracts/handles.js'

/** How long a name that was found as it is called is not listed again: a program saves one file many times. */
const KEEP_MS = 2000

const partsOf = (path: string): string[] => path.split('/').filter((part) => part !== '' && part !== '.')

/** `handle`, whose files are written, moved and removed only under the names they have. */
export function underOwnNames (handle: DirectoryHandle): DirectoryHandle {
  if (!mayFoldNames()) return handle
  const found = new Map<string, number>()

  /** Throws where something is at `path` under another name than that: as one that is there, or as one that is `missing`. */
  const isItself = async (path: string, missing = false): Promise<void> => {
    const parts = partsOf(path)
    const key = parts.join('/')
    const known = found.get(key)
    if (known !== undefined && Date.now() - known < KEEP_MS) return
    // Nothing there, or nothing that may be looked at: the call itself says what of it.
    const there = await handle.stat(path).then(() => true, (error: unknown) => { if ((error as { code?: unknown } | null)?.code === 'limit') throw error; return false })
    if (!there) return
    for (let nth = 0; nth < parts.length; nth++) {
      const names = await handle.readdir(nth === 0 ? undefined : parts.slice(0, nth).join('/'))
      const part = parts[nth] as string
      if (names.includes(part)) continue
      const other = names.find((name) => meetingKey(name) === meetingKey(part))
      if (other === undefined) continue
      const [code, platformCode] = missing ? ['notFound', 'ENOENT'] : ['exists', 'EEXIST']
      throw Object.assign(new Error(`${platformCode as string}: the folder has '${other}', which its disk takes for '${part}'`), { name: 'OrivonError', code, platformCode })
    }
    if (found.size > 1000) found.clear()
    found.set(key, Date.now())
  }

  const own: Partial<DirectoryHandle> = {
    writeFile: async (path, data) => {
      await isItself(path)
      await handle.writeFile(path, data)
    },
    open: async (path, flags) => {
      if (/[wa+]/.test(flags)) await isItself(path)
      return await handle.open(path, flags)
    },
    rename: async (from, to) => {
      // A file may change the case of its own name.
      const [source, target] = [from, to].map((path) => meetingKey(partsOf(path).join('/')))
      await isItself(from, true)
      if (source !== target) await isItself(to)
      found.clear()
      await handle.rename(from, to)
    },
    rm: async (path, options) => {
      await isItself(path, true)
      found.clear()
      await handle.rm(path, options)
    },
    ...(typeof handle.rmdir === 'function'
      ? {
          rmdir: async (path: string) => {
            await isItself(path, true)
            found.clear()
            await handle.rmdir(path)
          }
        }
      : {})
  }
  return new Proxy({} as DirectoryHandle, {
    get: (_target, name) => {
      const mine = (own as Record<string | symbol, unknown>)[name]
      const theirs = Reflect.get(handle, name) as unknown
      return mine ?? (typeof theirs === 'function' ? theirs.bind(handle) as unknown : theirs)
    }
  })
}
