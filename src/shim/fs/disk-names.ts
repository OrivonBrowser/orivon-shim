// Names Linux takes and the store refuses. `orivon.fs` refuses on every system a name that is a Windows device with any
// extension (`aux.c`, `con`), a backslash, a leading `C:` and a name of blanks only; a Windows disk refuses more. Such a
// name is kept under another one and read back under its own, by a rule that needs no table: the offending character
// moves to U+F000 plus its code (for a device name its last letter, for a byte that is no part of UTF-8 U+F080 to
// U+F0FF), and U+F000 before a character says it is that character itself. Everything above this file, the keys of the
// shim's own stores and what watchers hear included, has the program's names; everything below has the disk's.
//
// A name the disk holds that the rule did not make, though it has such a character (the page's own), is read back as it
// is. It goes down unchanged too once it was listed, and a call that finds nothing under the rule's name tries it.

import type { Orivon } from '../../contracts/capability-api.js'
import { getOrivon } from '../orivon-global.js'
import { onWindows } from './host-system.js'
import type { SyncOrivonFs } from './sync-orivon.js'

const MOVED = 0xf000
const QUOTE = '\uf000'
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/
const DRIVE = /^[a-zA-Z]:/
const WINDOWS_ONLY = /[<>:"|?*\x01-\x1f]/
/** Whether any segment of a path may need another name: the one look an ordinary path costs. */
const MAYBE = /[\\\udc80-\udcff\uf000-\uf0ff]|(?:^|\/)(?:(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?=[ ./]|$)|[a-z]:|\s+(?=\/|$))/iu
const MAYBE_ON_WINDOWS = /[<>:"|?*\x01-\x1f]|[. ](?=\/|$)/u
const RESERVED = /[\uf000-\uf0ff]/

const moved = (code: number): string => String.fromCharCode(MOVED + code)

/** One segment of a path as the disk keeps it. Never `.`, `..`, empty or with a `/` unless it was so. */
export function diskSegment (segment: string, windows: boolean): string {
  if (segment === '' || segment === '.' || segment === '..') return segment
  const parts = segment.split('')
  for (let at = 0; at < parts.length; at++) {
    const code = segment.charCodeAt(at)
    if (code >= 0xdc80 && code <= 0xdcff && !((segment.charCodeAt(at - 1) & 0xfc00) === 0xd800)) parts[at] = moved(code - 0xdc00)
    else if (code >= MOVED && code <= MOVED + 0xff) parts[at] = QUOTE + parts[at]
    else if (code === 0x5c || (windows && WINDOWS_ONLY.test(parts[at] as string))) parts[at] = moved(code)
  }
  const move = (at: number): void => { if (parts[at] === segment[at]) parts[at] = moved(segment.charCodeAt(at)) }
  if (DRIVE.test(segment)) move(1)
  // Windows looks a device up by what is before the first dot, less the spaces that end it.
  const base = (segment.split('.')[0] as string).replace(/[ .]+$/, '')
  if (DEVICE.test(base.toUpperCase())) move(base.length - 1)
  const last = segment.length - 1
  if (parts.join('').trim() === '') {
    if (segment.charCodeAt(last) < 0x80) move(last)
    else parts[0] = QUOTE + parts[0]
  }
  if (windows && (segment[last] === '.' || segment[last] === ' ')) move(last)
  return parts.join('')
}

/** A segment the disk holds, as the program knows it: one this rule did not make stays as it is. */
export function programSegment (segment: string, windows: boolean): string {
  if (!RESERVED.test(segment)) return segment
  let out = ''
  for (let at = 0; at < segment.length; at++) {
    const code = segment.charCodeAt(at)
    if (code === MOVED && at + 1 < segment.length) out += segment[++at]
    else if (code > MOVED && code < MOVED + 0x80) out += String.fromCharCode(code - MOVED)
    else if (code >= MOVED + 0x80 && code <= MOVED + 0xff) out += String.fromCharCode(0xdc00 + code - MOVED)
    else out += segment[at]
  }
  return diskSegment(out, windows) === segment ? out : segment
}

/** The names seen on the disk that the rule did not make, which are their own names there: each with its folder. */
const asTheyAre = new Set<string>()
const AS_THEY_ARE_MOST = 4096

/** `folder` as the disk names it, ending in a slash unless it is the top one. */
const inside = (folder: string, segment: string): string => segment === '' || segment === '.' ? folder : `${folder}${segment}/`

function keepAsItIs (folder: string, segment: string): void {
  if (asTheyAre.size >= AS_THEY_ARE_MOST) asTheyAre.clear()
  asTheyAre.add(`${folder}${segment}`)
}

export function diskPath (path: string, windows = onWindows()): string {
  if (!MAYBE.test(path) && !(windows && MAYBE_ON_WINDOWS.test(path))) return path
  let folder = ''
  return path.split('/').map((segment) => {
    const name = asTheyAre.has(`${folder}${segment}`) ? segment : diskSegment(segment, windows)
    folder = inside(folder, name)
    return name
  }).join('/')
}

/** `path` as the program knows it; `under` is the folder a listed name was found in, as the disk names it. */
export function programPath (path: string, windows = onWindows(), under = ''): string {
  if (!RESERVED.test(path)) return path
  let folder = under.split('/').reduce(inside, '')
  return path.split('/').map((segment) => {
    const name = programSegment(segment, windows)
    if (name === segment && diskSegment(segment, windows) !== segment) keepAsItIs(folder, segment)
    folder = inside(folder, segment)
    return name
  }).join('/')
}

export const diskName = (name: string): string => diskPath(name)
export const programName = (name: string, under = ''): string => programPath(name, onWindows(), under)

/** The members of `orivon.fs`, or of its blocking twin, whose arguments are paths, and how many of them. */
const PATHS = { readFile: 1, readFileSync: 1, writeFile: 1, open: 1, mkdir: 1, readdir: 1, stat: 1, rm: 1, rmdir: 1, utimes: 1, chmod: 1, rename: 2 } as const

type Call = (...args: unknown[]) => unknown

const isMissing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'notFound'

/**
 * `run` with the names the rule gives, and where that finds nothing and a name has one of the rule's characters, once more
 * with the names as they were given: what is then found was never the rule's.
 */
function eitherName (args: readonly unknown[], count: number, path: (value: string) => string, run: (args: unknown[]) => unknown): unknown {
  const turned = args.map((value, at) => at < count && typeof value === 'string' ? path(value) : value)
  const odd = args.slice(0, count).filter((value, at): value is string => typeof value === 'string' && value !== turned[at] && RESERVED.test(value))
  if (odd.length === 0) return run(turned)
  const asGiven = (failure: unknown): unknown => {
    if (!isMissing(failure)) throw failure
    const found = (result: unknown): unknown => {
      for (const value of odd) {
        value.split('/').reduce((folder, segment) => {
          if (RESERVED.test(segment)) keepAsItIs(folder, segment)
          return inside(folder, segment)
        }, '')
      }
      return result
    }
    let result: unknown
    try {
      result = run([...args])
    } catch {
      throw failure
    }
    return result instanceof Promise ? result.then(found, () => { throw failure }) : found(result)
  }
  try {
    const result = run(turned)
    return result instanceof Promise ? result.catch(asGiven) : result
  } catch (failure) {
    return asGiven(failure)
  }
}

/** `inner` with each path it is given turned by `path`, and each name it lists by `listed`. */
function renaming<T extends object> (inner: T, path: (value: string) => string, listed: (value: string, under: string) => string): T {
  const own = inner as unknown as Record<string, unknown>
  const out = {}
  // Looked up when asked for: a host's stand-in may refuse the look itself, and what `inner` lacks stays lacking.
  const member = (name: string, turn: (call: Call) => Call): void => {
    // orivon:locked-global -- `out` is the wrapper this function builds, never a page global
    Object.defineProperty(out, name, { enumerable: true, get: () => typeof own[name] === 'function' ? turn(own[name] as Call) : own[name] })
  }
  for (const [name, count] of Object.entries(PATHS)) {
    member(name, (call) => (...args) => {
      let asked: unknown
      const result = eitherName(args, count, path, (turned) => { asked = turned[0]; return call.apply(own, turned) })
      if (name !== 'readdir') return result
      // With `kinds` a name comes with what it is.
      const names = (found: unknown): unknown => (found as ReadonlyArray<string | { readonly name: string }>).map((each) => {
        const under = typeof asked === 'string' ? asked : ''
        return typeof each === 'string' ? listed(each, under) : { ...each, name: listed(each.name, under) }
      })
      return result instanceof Promise ? result.then(names) : names(result)
    })
  }
  member('userSelected', (call) => (...args) => call.apply(own, args))
  return out as T
}

const onDisk = new WeakMap<object, object>()
const fromDisk = new WeakMap<object, object>()

function once<T extends object> (cache: WeakMap<object, object>, inner: T, make: () => T): T {
  let made = cache.get(inner) as T | undefined
  if (made === undefined) cache.set(inner, made = make())
  return made
}

/** `fs` under the program's own names: what every part of the shim that takes a program's path calls. */
export function diskNames<T extends object> (fs: T): T {
  // A kernel that is given no files asks for none.
  if (fs === undefined) return fs
  return once(onDisk, fs, () => renaming(fs, diskName, programName))
}

/** `fs` under the disk's names, for a caller whose paths have been turned already: the page answering a thread's calls. */
export function namedByDisk (fs: SyncOrivonFs): SyncOrivonFs {
  return once(fromDisk, fs, () => renaming(fs, programName, diskName))
}

/** The page's own `orivon.fs`, under the program's names. */
export const appFs = (): Orivon['fs'] => diskNames(getOrivon().fs)
