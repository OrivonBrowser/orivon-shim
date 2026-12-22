// A path of the program turned into the one it leads to: `.` and `..` taken out and the site's symbolic links followed,
// left to right, so that a `..` after a link is its target's parent, as it is in a file system.

import { fail } from './errno.js'
import { placeOf } from './places.js'

/** Linux's own bound on the links one path may pass through, and on a path's length. */
const MAX_FOLLOWED = 40
export const MAX_PATH = 4096

export interface Walked {
  /** Absolute, with no `.`, `..` or doubled slash. */
  readonly path: string
  /** Written with a trailing slash: only a folder fits. */
  readonly trailingSlash: boolean
  /** The last part as written, before any link: `.` and `..` cannot be removed. */
  readonly lastPart: string
}

function partsOf (text: string): string[] {
  return text.split('/').filter((part) => part !== '' && part !== '.')
}

/** `base` is the absolute folder a relative `path` starts from. `linkAt` answers a link's target by the key of the files. */
export function walk (base: string, path: string, followLast: boolean, linkAt: (key: string) => string | undefined): Walked {
  if (path === '') fail('ENOENT')
  if (path.includes('\0')) fail('EINVAL')
  if (path.length > MAX_PATH) fail('ENAMETOOLONG')
  const trailingSlash = path.endsWith('/')
  const lastPart = path.replace(/\/+$/, '').split('/').pop() as string
  const queue = partsOf(path.startsWith('/') ? path : `${base}/${path}`)
  const done: string[] = []
  let followed = 0
  while (queue.length > 0) {
    const part = queue.shift() as string
    if (part === '..') {
      done.pop()
      continue
    }
    done.push(part)
    if (queue.length === 0 && !followLast && !trailingSlash) break
    const place = placeOf(`/${done.join('/')}`)
    const target = place.kind === 'files' ? linkAt(place.key) : undefined
    if (target === undefined) continue
    if ((followed += 1) > MAX_FOLLOWED) fail('ELOOP')
    done.pop()
    if (target.startsWith('/')) done.length = 0
    queue.unshift(...partsOf(target))
  }
  return { path: `/${done.join('/')}`, trailingSlash, lastPart }
}
