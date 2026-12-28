// What a path of the program names. The site's files are both `/` and the virtual root (child-process/spawn.ts's
// preopens), so one file has two spellings; the devices and the few folders a Linux program expects are answered here
// and are in no store.

import { isShimFolder } from '../../../wasi/root-marks.js'
import { PICKED_ROOT } from '../../../../shim-electron/picked-paths.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'

/** The folder above the virtual root: it is walked by every path under it. */
export const ABOVE_ROOT = VIRTUAL_ROOT.slice(0, VIRTUAL_ROOT.lastIndexOf('/'))

/** Folders every program may count on: a real folder of the site shadows them, and the first file made in one makes it real. */
export const EXPECTED_FOLDERS: readonly string[] = ['tmp', 'etc', 'bin']

export const DEVICE_NAMES = ['null', 'zero', 'random', 'urandom', 'full', 'tty', 'stdin', 'stdout', 'stderr'] as const
export type DeviceName = typeof DEVICE_NAMES[number]

export type Place =
  /**
   * A path of the site's files, relative to their root; `.` is the root. `expected` is set where the path names one of the
   * expected folders from `/`: from the virtual root, `bin` is only what the site has there.
   */
  | { readonly kind: 'files', readonly key: string, readonly expected?: true }
  /** A folder that exists only here. */
  | { readonly kind: 'virtual', readonly path: string }
  | { readonly kind: 'device', readonly name: DeviceName }
  /** `/dev/fd/N` and `/proc/self/fd/N`: the descriptor itself. */
  | { readonly kind: 'descriptor', readonly fd: number }
  /** A file system in the kernel's memory, mounted at `mount`; `key` is the path below it, `''` the mount. */
  | { readonly kind: 'memory', readonly mount: string, readonly key: string }
  /** A file, folder or link of `/proc` or `/sys` (made/). */
  | { readonly kind: 'made' }
  /** `/proc/self/exe`. */
  | { readonly kind: 'exe' }
  /** `/dev/ptmx` (no number) and `/dev/pts/N`. */
  | { readonly kind: 'pty', readonly number?: number }
  /** `/dev/mqueue` (`name` empty) and the message queues in it. */
  | { readonly kind: 'mqueue', readonly name: string }
  | { readonly kind: 'none' }

/**
 * The folders that are a file system in the kernel's memory (memory.ts), not the site's files. `/dev/shm` is where named
 * semaphores and shared memory objects are files.
 */
export const MEMORY_MOUNTS: string[] = ['/dev/shm']

/** A further folder held in memory, for every kernel of this realm from now on. */
export function mountInMemory (mount: string): void {
  if (!MEMORY_MOUNTS.includes(mount)) MEMORY_MOUNTS.push(mount)
}

const VIRTUAL_FOLDERS: ReadonlySet<string> = new Set([ABOVE_ROOT, '/dev', '/dev/pts'])

/** The names under `/dev` that are links, as on Linux: opening one opens the descriptor it leads to. */
export const DEVICE_LINKS: ReadonlyMap<string, string> = new Map([
  ['/dev/fd', '/proc/self/fd'], ['/dev/stdin', '/proc/self/fd/0'], ['/dev/stdout', '/proc/self/fd/1'], ['/dev/stderr', '/proc/self/fd/2']
])

/** `path` is absolute and holds no `.`, `..` or empty part (walk.ts makes it so). */
export function placeOf (path: string): Place {
  if (path === VIRTUAL_ROOT || path === '/') return { kind: 'files', key: '.' }
  if (path.startsWith(`${VIRTUAL_ROOT}/`)) {
    const key = path.slice(VIRTUAL_ROOT.length + 1)
    return isShimFolder(key) ? { kind: 'none' } : { kind: 'files', key }
  }
  if (VIRTUAL_FOLDERS.has(path)) return { kind: 'virtual', path }
  // What the person picked is beside the app's files. Who serves this program its files knows which of these paths are picks.
  if (path === PICKED_ROOT || path.startsWith(`${PICKED_ROOT}/`)) return { kind: 'files', key: path.slice(1) }
  if (path.startsWith(`${ABOVE_ROOT}/`)) return { kind: 'none' }
  const descriptor = /^\/(?:dev|proc\/self)\/fd\/(\d{1,6})$/.exec(path)
  if (descriptor !== null) return { kind: 'descriptor', fd: Number(descriptor[1]) }
  if (path === '/proc/self/exe') return { kind: 'exe' }
  const mount = MEMORY_MOUNTS.find((at) => path === at || path.startsWith(`${at}/`))
  if (mount !== undefined) return { kind: 'memory', mount, key: path.slice(mount.length + 1) }
  const queue = /^\/dev\/mqueue(?:\/([^/]+))?$/.exec(path)
  if (queue !== null) return { kind: 'mqueue', name: queue[1] ?? '' }
  if (path === '/dev/ptmx') return { kind: 'pty' }
  const pts = /^\/dev\/pts\/(\d{1,6})$/.exec(path)
  if (pts !== null) return { kind: 'pty', number: Number(pts[1]) }
  if (path.startsWith('/dev/')) {
    const name = path.slice('/dev/'.length)
    return (DEVICE_NAMES as readonly string[]).includes(name) ? { kind: 'device', name: name as DeviceName } : { kind: 'none' }
  }
  if (/^\/(?:proc|sys)(?:\/|$)/.test(path)) return { kind: 'made' }
  const key = path.slice(1)
  if (isShimFolder(key)) return { kind: 'none' }
  return EXPECTED_FOLDERS.includes(key) ? { kind: 'files', key, expected: true } : { kind: 'files', key }
}

/** The key of the expected folder that `path`, written from `/`, lies inside. */
export function expectedFolderAbove (path: string): string | undefined {
  if (path.startsWith(`${ABOVE_ROOT}/`)) return undefined
  return EXPECTED_FOLDERS.find((folder) => path.startsWith(`/${folder}/`))
}

/** How the file events name what is at a place: by the store and its key, so every spelling of a path is one name. */
export function eventPath (place: Place): string | undefined {
  if (place.kind === 'files') return place.key === '.' ? 'f' : `f/${place.key}`
  if (place.kind === 'memory') return place.key === '' ? `m${place.mount}` : `m${place.mount}/${place.key}`
  return undefined
}
