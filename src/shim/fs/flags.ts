// `fs.open` flags: Node takes a string ('r', 'wx', ...) or a number built from
// fs.constants.O_*; orivon.fs takes the strings only. This maps a number onto
// the string that opens the file the same way, opens O_CREAT without
// O_TRUNC in two steps (CREATE_IN_PLACE), and refuses (EINVAL) any other
// combination no string flag expresses rather than opening it differently.
//
// Every O_* bit of fs.constants is accepted where honouring it is possible and refused by name where it is not.
// O_NONBLOCK, O_NOCTTY and O_NOATIME are accepted and dropped, and O_NOFOLLOW refuses a link the shim keeps: orivon.fs resolves a symlink that stays
// inside the root transparently and denies one that would leave it, a file open never blocks, no file here is a
// terminal, and no access time is kept apart from the modification time. O_SYNC and O_DSYNC are carried to the handle,
// which syncs after every write, and O_DIRECTORY makes the open fail ENOTDIR on anything that is not a folder
// (handle.ts). O_DIRECT is accepted and dropped too: it asks for unbuffered I/O, and writes go through the browser's own cache.

import { FS_CONSTANTS as C } from './constants.js'
import { fsError } from './errors.js'
import { invalidValue } from './arguments.js'

/** The bits dropped without a trace: nothing here could tell they were set. */
const DROPPED_BITS = C.O_NONBLOCK | C.O_NOFOLLOW | C.O_NOCTTY | C.O_NOATIME | C.O_DIRECT
const KNOWN_BITS = C.O_WRONLY | C.O_RDWR | C.O_CREAT | C.O_EXCL | C.O_TRUNC | C.O_APPEND | C.O_SYNC | C.O_DIRECTORY | DROPPED_BITS

function refuse (why: string): never {
  throw fsError('EINVAL', `invalid argument (${why})`, 'open')
}

/** Every string Node's `stringToFlags` knows: a flag outside it is `ERR_INVALID_ARG_VALUE`, as Node's. */
const FLAG_NAMES: ReadonlySet<string> = new Set([
  'r', 'rs', 'sr', 'r+', 'rs+', 'sr+', 'w', 'wx', 'xw', 'w+', 'wx+', 'xw+',
  'a', 'ax', 'xa', 'as', 'sa', 'a+', 'ax+', 'xa+', 'as+', 'sa+'
])

/** The spellings orivon.fs does not take, as the one it does; `true` for those written with `s`, which syncs after each write. */
const SPELLINGS: ReadonlyMap<string, readonly [string, boolean]> = new Map([
  ['sr', ['rs', false]], ['sr+', ['rs+', false]], ['xw', ['wx', false]], ['xw+', ['wx+', false]], ['xa', ['ax', false]],
  ['xa+', ['ax+', false]], ['as', ['a', true]], ['sa', ['a', true]], ['as+', ['a+', true]], ['sa+', ['a+', true]]
])

/** An open's flags as the shim carries them: the string orivon.fs takes, and what the handle does beside it. */
export interface OpenRequest {
  readonly flags: string
  /** O_SYNC or O_DSYNC: every write is followed by a sync. */
  readonly synchronous: boolean
  /** O_DIRECTORY: the open fails ENOTDIR unless the path is a folder. */
  readonly directory: boolean
  /** O_NOFOLLOW: the open fails ELOOP on a symbolic link. */
  readonly noFollow?: boolean | undefined
}

export function openRequest (flags: string | number | null | undefined): OpenRequest {
  if (flags === null || flags === undefined) return { flags: 'r', synchronous: false, directory: false }
  if (typeof flags === 'string') {
    if (!FLAG_NAMES.has(flags)) throw invalidValue('flags', flags)
    const [taken, synchronous] = SPELLINGS.get(flags) ?? [flags, false]
    return { flags: taken, synchronous, directory: false }
  }
  if (typeof flags !== 'number') throw invalidValue('flags', flags)
  if (!Number.isInteger(flags) || flags < 0) refuse('flags must be a non-negative integer')
  const syncBits = flags & C.O_SYNC
  if (syncBits !== 0 && syncBits !== C.O_DSYNC && syncBits !== C.O_SYNC) refuse(`flag bits ${syncBits} are not supported`)
  if ((flags & ~KNOWN_BITS) !== 0) refuse(`flag bits ${flags & ~KNOWN_BITS} are not supported`)
  const synchronous = (flags & C.O_DSYNC) !== 0
  const directory = (flags & C.O_DIRECTORY) !== 0
  const noFollow = (flags & C.O_NOFOLLOW) !== 0
  const bits = flags & ~(DROPPED_BITS | C.O_SYNC | C.O_DIRECTORY)
  const access = bits & 3
  if (access === 3) refuse('O_WRONLY | O_RDWR')
  const create = (bits & C.O_CREAT) !== 0
  const exclusive = (bits & C.O_EXCL) !== 0
  const truncate = (bits & C.O_TRUNC) !== 0
  const append = (bits & C.O_APPEND) !== 0
  const plus = access === C.O_RDWR ? '+' : ''
  const request = (mapped: string): OpenRequest => ({ flags: mapped, synchronous, directory, ...(noFollow ? { noFollow } : {}) })
  if (directory && (access !== C.O_RDONLY || create || exclusive || truncate || append)) refuse('O_DIRECTORY needs a read-only open and none of O_CREAT, O_EXCL, O_TRUNC and O_APPEND')
  if (access === C.O_RDONLY) {
    if (create || exclusive || truncate || append) refuse('O_CREAT, O_EXCL, O_TRUNC and O_APPEND need a writable open')
    return request('r')
  }
  if (exclusive && !create) refuse('O_EXCL without O_CREAT')
  if (append) {
    if (!create) refuse('O_APPEND without O_CREAT')
    // A file that O_EXCL makes is empty already.
    if (truncate && !exclusive) return request(`${EMPTIED_APPEND}${plus}`)
    return request(`${exclusive ? 'ax' : 'a'}${plus}`)
  }
  if (truncate) {
    if (!create) refuse('O_TRUNC without O_CREAT')
    return request(`${exclusive ? 'wx' : 'w'}${plus}`)
  }
  if (create) return request(exclusive ? `wx${plus}` : CREATE_IN_PLACE)
  return request('r+')
}

/** `openRequest`'s string alone, for a caller with nothing to do beside the flags. */
export function normalizeOpenFlags (flags: string | number | null | undefined): string {
  return openRequest(flags).flags
}

/**
 * What O_CREAT asks for without O_TRUNC, O_APPEND or O_EXCL: create the file
 * if it is missing and keep what is there (random-access-file, webtorrent's
 * disk store, opens every file this way). No string flag says that, so
 * openFlagged opens it in two steps, and orivon.fs never sees this value. A
 * write-only request opens read-write, as O_WRONLY alone already does.
 */
export const CREATE_IN_PLACE = 'r+ (create)'

/**
 * What O_APPEND asks for with O_TRUNC (localdrive writes every file this way): empty the file, then write at its end whoever
 * else writes to it. No string flag says that, so openFlagged empties the file with one open and appends with the next, and
 * orivon.fs never sees this value.
 */
export const EMPTIED_APPEND = 'a (emptied)'
const EMPTIED = new Map([[EMPTIED_APPEND, 'a'], [`${EMPTIED_APPEND}+`, 'a+']])

/** A second opener can create the file between the two steps; after this many rounds the last error stands. */
const CREATE_ATTEMPTS = 3

function codeIs (error: unknown, ...codes: readonly string[]): boolean {
  return typeof error === 'object' && error !== null && codes.includes(String((error as { code?: unknown }).code))
}

/** `open(path, flags)` for any flag normalizeOpenFlags returns: CREATE_IN_PLACE is 'r+', then 'wx+' when the file is missing, then 'r+' again if it appeared meanwhile. */
export async function openFlagged<H> (open: (path: string, flags: string) => Promise<H>, path: string, flags: string): Promise<H> {
  const append = EMPTIED.get(flags)
  if (append !== undefined) {
    await (await open(path, 'w') as { close: () => unknown }).close()
    return await open(path, append)
  }
  if (flags !== CREATE_IN_PLACE) return await open(path, flags)
  for (let attempt = 1; ; attempt++) {
    try {
      return await open(path, 'r+')
    } catch (error) {
      if (!codeIs(error, 'notFound', 'ENOENT')) throw error
    }
    try {
      return await open(path, 'wx+')
    } catch (error) {
      if (!codeIs(error, 'exists', 'EEXIST') || attempt === CREATE_ATTEMPTS) throw error
    }
  }
}

/** openFlagged's synchronous twin, for the *Sync family. */
export function openFlaggedSync<H> (open: (path: string, flags: string) => H, path: string, flags: string): H {
  const append = EMPTIED.get(flags)
  if (append !== undefined) {
    ;(open(path, 'w') as { close: () => unknown }).close()
    return open(path, append)
  }
  if (flags !== CREATE_IN_PLACE) return open(path, flags)
  for (let attempt = 1; ; attempt++) {
    try {
      return open(path, 'r+')
    } catch (error) {
      if (!codeIs(error, 'notFound', 'ENOENT')) throw error
    }
    try {
      return open(path, 'wx+')
    } catch (error) {
      if (!codeIs(error, 'exists', 'EEXIST') || attempt === CREATE_ATTEMPTS) throw error
    }
  }
}
