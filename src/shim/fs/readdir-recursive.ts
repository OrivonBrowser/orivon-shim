// `readdir` with `recursive`, in Node 24's three orders. The listing of each folder is `readdir`'s own, as Dirents
// (core.ts, core-sync.ts), so confinement, links, the root and the folders above it behave there as they do for one level.
//
// Node's callback and sync forms walk breadth first and go into a link that leads to a folder; the promise form takes the
// last folder queued first, and goes into a link only for names, not with `withFileTypes`. Names are relative to the folder
// asked for, and a Dirent's `parentPath` is that folder as written for its own entries and the joined path below it. An
// encoding applies to each name before the walk joins it, as in Node: `buffer` is refused for the join, and in `hex` or
// `base64` no encoded name is a folder, so the walk stays at one level.

import { Buffer } from 'buffer'
import { join } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { doReaddir, doStat, type ReaddirOptions } from './core.js'
import { doReaddirSync, doStatSync } from './core-sync.js'
import { getOptions, validateBoolean } from './arguments.js'
import { nameIn } from './entry-name.js'
import { pathText, type PathLike } from './paths.js'
import { direntNamed, type NodeDirent } from './stats.js'

export type ReaddirResult = ReadonlyArray<string | Uint8Array | NodeDirent>

/** `readdir`'s entries as the walk lists a folder: every one a Dirent, the names as strings. */
const LISTING = { encoding: null, withFileTypes: true } as const

interface Request {
  readonly base: string
  readonly types: boolean
  readonly encoding: string
}

function requestOf (path: PathLike, options: unknown): Request {
  const read = getOptions(options, { encoding: 'utf8' }) as ReaddirOptions
  return { base: pathText(path), types: Boolean(read.withFileTypes), encoding: read.encoding ?? 'utf8' }
}

/** Whether these options ask for the walk. Node checks that `recursive` is a boolean in the callback and sync forms (`checked`), and not in the promise form. */
export function wantsRecursive (options: unknown, checked: boolean): boolean {
  if (typeof options !== 'object' || options === null) return false
  const { recursive } = options as { recursive?: unknown }
  if (checked && recursive !== undefined && recursive !== null) validateBoolean(recursive, 'options.recursive')
  return Boolean(recursive)
}

/** The path of an entry of `folder`; a `Buffer` name is refused, as `path.join` refuses it in Node. */
function joined (folder: string, name: string | Uint8Array): string {
  if (typeof name !== 'string') throw invalidArgType('path', 'of type string', name)
  return join(folder, name)
}

/** One folder's entries, named in the encoding, with `folder` as their parent. */
function named (entries: readonly NodeDirent[], folder: string, encoding: string): readonly NodeDirent[] {
  return entries.map((entry) => direntNamed(entry, nameIn(entry.name, encoding), folder))
}

/** What the walk keeps of an entry it has met: what is answered for it, and where it is if it is to be listed. */
interface Folder { readonly path: string, readonly relative: string }

function answerFor (request: Request, folder: Folder, entry: NodeDirent): { result: string | Uint8Array | NodeDirent, relative: string } {
  if (request.types) return { result: entry, relative: '' }
  const relative = joined(folder.relative, entry.name)
  return { result: relative, relative }
}

async function isFolderAt (path: string): Promise<boolean> {
  try {
    return (await doStat(path)).isDirectory()
  } catch {
    return false
  }
}

function isFolderAtSync (path: string): boolean {
  try {
    return doStatSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * The folder to list for `entry`, or `undefined`. `followLinks` is false where Node asks the Dirent alone (the promise
 * form with `withFileTypes`). The kind of an entry is the listing's own, asked of the disk only for a link, or when the
 * encoded name is not the name that was listed.
 */
function needsStat (request: Request, entry: NodeDirent, listedName: string, followLinks: boolean): boolean | 'stat' {
  if (entry.name !== listedName) return request.types && !followLinks ? entry.isDirectory() : 'stat'
  if (entry.isDirectory()) return true
  return followLinks && entry.isSymbolicLink() ? 'stat' : false
}

/** The promise form (`node:fs/promises`). */
export async function readdirRecursivePromise (path: PathLike, options: unknown): Promise<ReaddirResult> {
  const request = requestOf(path, options)
  const result: Array<string | Uint8Array | NodeDirent> = []
  const queue: Array<{ folder: Folder, entries: readonly NodeDirent[] }> = [
    { folder: { path: request.base, relative: '' }, entries: await doReaddir(request.base, LISTING) }
  ]
  while (queue.length > 0) {
    const { folder, entries } = queue.pop() as (typeof queue)[number]
    const shown = named(entries, folder.path, request.encoding)
    for (const [index, entry] of shown.entries()) {
      const answer = answerFor(request, folder, entry)
      result.push(answer.result)
      const inside = needsStat(request, entry, entries[index]?.name ?? '', !request.types)
      if (inside === false) continue
      const below = joined(folder.path, entry.name)
      if (inside === 'stat' && !await isFolderAt(below)) continue
      queue.push({ folder: { path: below, relative: answer.relative }, entries: await doReaddir(below, LISTING) })
    }
  }
  return result
}

/** The callback form: breadth first, links followed. */
export async function readdirRecursiveCallback (path: PathLike, options: unknown): Promise<ReaddirResult> {
  const request = requestOf(path, options)
  const result: Array<string | Uint8Array | NodeDirent> = []
  const queue: Folder[] = [{ path: request.base, relative: '' }]
  for (let index = 0; index < queue.length; index += 1) {
    const folder = queue[index] as Folder
    const entries = await doReaddir(folder.path, LISTING)
    const shown = named(entries, folder.path, request.encoding)
    for (const [at, entry] of shown.entries()) {
      const answer = answerFor(request, folder, entry)
      result.push(answer.result)
      const inside = needsStat(request, entry, entries[at]?.name ?? '', true)
      if (inside === false) continue
      const below = joined(folder.path, entry.name)
      if (inside === true || await isFolderAt(below)) queue.push({ path: below, relative: answer.relative })
    }
  }
  return result
}

/** The sync form: the callback form's order, over the synchronous listing. */
export function readdirRecursiveSync (path: PathLike, options: unknown): ReaddirResult {
  const request = requestOf(path, options)
  const result: Array<string | Uint8Array | NodeDirent> = []
  const queue: Folder[] = [{ path: request.base, relative: '' }]
  for (let index = 0; index < queue.length; index += 1) {
    const folder = queue[index] as Folder
    const entries = doReaddirSync(folder.path, LISTING)
    const shown = named(entries, folder.path, request.encoding)
    for (const [at, entry] of shown.entries()) {
      const answer = answerFor(request, folder, entry)
      result.push(answer.result)
      const inside = needsStat(request, entry, entries[at]?.name ?? '', true)
      if (inside === false) continue
      const below = joined(folder.path, entry.name)
      if (inside === true || isFolderAtSync(below)) queue.push({ path: below, relative: answer.relative })
    }
  }
  return result
}
