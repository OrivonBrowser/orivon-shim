// A path of the program turned into the one it leads to: `.` and `..` taken out and the site's symbolic links followed,
// left to right, so that a `..` after a link is its target's parent, as it is in a file system.

import { fail } from './errno.js'
import { type Place, placeOf } from './places.js'
import { LIMITS } from '../limits.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

/** Linux's own bound on the links one path may pass through, and on a path's length. */
const MAX_FOLLOWED = 40
export const MAX_PATH = LIMITS.pathBytes
/** The most names one walk goes through, links' targets included: each costs a look at the table of links. */
const MAX_PARTS = 1 << 13

export interface Walked {
  /** Absolute, with no `.`, `..` or doubled slash. */
  readonly path: string
  /** What a `..` was taken after, which has to be a folder for the path to mean anything. */
  readonly folders: readonly string[]
  /** The links followed, whose folders have to be searched as much as the ones of `path`. */
  readonly links: readonly string[]
  /** Written with a trailing slash or as `.` or `..`: only a folder fits. */
  readonly trailingSlash: boolean
  /** The last part as written, before any link: `.` and `..` cannot be removed. */
  readonly lastPart: string
}

function partsOf (text: string): string[] {
  return text.split('/').filter((part) => part !== '' && part !== '.')
}

/** PATH_MAX counts bytes and the NUL after them. */
export function tooLong (path: string): boolean {
  return path.length >= MAX_PATH || (path.length * 4 >= MAX_PATH && bytesOfText(path).length >= MAX_PATH)
}

/** `base` is the absolute folder a relative `path` starts from. `linkAt` answers the target of the link at a place. */
export function walk (base: string, path: string, followLast: boolean, linkAt: (place: Place, path: string) => string | undefined): Walked {
  if (path === '') fail('ENOENT')
  if (path.includes('\0')) fail('EINVAL')
  if (tooLong(path)) fail('ENAMETOOLONG')
  const lastPart = path.replace(/\/+$/, '').split('/').pop() as string
  const trailingSlash = path.endsWith('/') || lastPart === '.' || lastPart === '..'
  // `ours` marks the names the program wrote and the targets of their links: the folder a relative path starts from is
  // one, or nothing under it is there.
  const queued = (text: string, ours: boolean): Array<{ readonly name: string, readonly ours: boolean }> => partsOf(text).map((name) => ({ name, ours }))
  const queue = path.startsWith('/') ? queued(path, true) : [...queued(base, false), ...queued(path, true)]
  const done: Array<{ readonly name: string, readonly ours: boolean }> = []
  const at = (): string => `/${done.map((part) => part.name).join('/')}`
  const folders = new Set<string>()
  const links: string[] = []
  let followed = 0
  let parts = 0
  while (queue.length > 0) {
    const part = queue.shift() as { readonly name: string, readonly ours: boolean }
    if ((parts += 1) > MAX_PARTS) fail('ENAMETOOLONG')
    if (part.name === '..') {
      if (done.at(-1)?.ours === true) folders.add(at())
      done.pop()
      continue
    }
    done.push(part)
    if (queue.length === 0 && !followLast && !trailingSlash) break
    const target = linkAt(placeOf(at()), at())
    if (target === undefined) continue
    if ((followed += 1) > MAX_FOLLOWED) fail('ELOOP')
    links.push(at())
    done.pop()
    if (target.startsWith('/')) done.length = 0
    queue.unshift(...queued(target, part.ours))
  }
  return { path: at(), folders: [...folders], links, trailingSlash, lastPart }
}
