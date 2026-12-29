// The calls of `orivon.fs` a browser may lack: a listing that says what each entry is (`readdir` with `kinds`), the listing
// of the root ('.'), `rmdir`, `utimes` and `chmod`. Each is asked for and, where the browser answers that it has none, not
// asked again: its caller does what it did before. On a page a missing member reads `undefined`; in a Worker every name
// answers and the call fails with `orivon has no method`, and a listing without the option answers names alone.

import type { DirectoryEntry } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { appFs } from './disk-names.js'
import { guarded } from './paths.js'
import { fsError, pathText, type FsCall } from './errors.js'
import { isUnnamed } from './shim-folders.js'
import { onWindows } from './host-system.js'
import { guardedSync, syncFs } from './sync-orivon.js'
import type { PickedTarget } from './picked.js'
import { pickedRmdir } from './picked.js'

export type Member = 'rmdir' | 'utimes' | 'chmod' | 'rootListing'

/** What each `orivon` has said it lacks: a realm has one, and a test makes another. */
const lacking = new WeakMap<object, Set<Member>>()

const lacks = (member: Member): boolean => lacking.get(getOrivon())?.has(member) === true

function noteLacking (member: Member): void {
  const orivon = getOrivon()
  const known = lacking.get(orivon)
  if (known === undefined) lacking.set(orivon, new Set([member]))
  else known.add(member)
}

const hasNoMethod = (error: unknown): boolean => /^(orivon|the pick) has no method/.test(String((error as { message?: unknown } | null)?.message))

/** A listing: the names, and what each is where the browser says. */
export interface Listed {
  readonly names: readonly string[]
  readonly kinds?: ReadonlyMap<string, DirectoryEntry> | undefined
}

type Answer = ReadonlyArray<string | DirectoryEntry>

export function listedFrom (answer: Answer): Listed {
  if (answer.every((entry) => typeof entry === 'string')) return { names: answer as readonly string[] }
  const entries = answer as readonly DirectoryEntry[]
  return { names: entries.map((entry) => entry.name), kinds: new Map(entries.map((entry) => [entry.name, entry])) }
}

/** Without the files a program has open that have no name. */
const named = (listed: Listed): Listed => listed.names.some(isUnnamed) ? { ...listed, names: listed.names.filter((name) => !isUnnamed(name)) } : listed

type ReaddirKinds = (path: string | undefined, opts: { kinds: true }) => Promise<Answer>

/** The listing of the folder at `at`, the app's own, with its kinds. */
export async function listKinds (at: string, call: FsCall): Promise<Listed> {
  return named(listedFrom(await guarded(async () => await (appFs().readdir as unknown as ReaddirKinds)(at, { kinds: true }), call)))
}

export function listKindsSync (at: string, call: FsCall, api: string): Listed {
  const fs = syncFs(api)
  return named(listedFrom(guardedSync(() => (fs.readdir as unknown as (path: string, opts: { kinds: true }) => Answer)(at, { kinds: true }), call)))
}

/** `rootListing`'s answer read: only one that says kinds comes from a browser that lists its root. */
function rootAnswer (answer: Answer): Listed | undefined {
  const listed = listedFrom(answer)
  return listed.kinds === undefined && listed.names.length > 0 ? undefined : { ...listed, kinds: listed.kinds ?? new Map() }
}

/** The root as the disk has it, or `undefined` where the browser does not list it (it refuses '.' as outside the app's files). */
export async function listRootKinds (call: FsCall): Promise<Listed | undefined> {
  if (lacks('rootListing')) return undefined
  try {
    const listed = rootAnswer(await guarded(async () => await (appFs().readdir as unknown as ReaddirKinds)('.', { kinds: true }), call))
    if (listed === undefined) noteLacking('rootListing')
    return listed
  } catch (error) {
    if ((error as { orivonCode?: unknown }).orivonCode === 'denied' || (error as { code?: unknown }).code === 'denied') noteLacking('rootListing')
    return undefined
  }
}

export function listRootKindsSync (call: FsCall, api: string): Listed | undefined {
  if (lacks('rootListing')) return undefined
  const fs = syncFs(api)
  try {
    const listed = rootAnswer(guardedSync(() => (fs.readdir as unknown as (path: string, opts: { kinds: true }) => Answer)('.', { kinds: true }), call))
    if (listed === undefined) noteLacking('rootListing')
    return listed
  } catch (error) {
    if ((error as { orivonCode?: unknown }).orivonCode === 'denied' || (error as { code?: unknown }).code === 'denied') noteLacking('rootListing')
    return undefined
  }
}

/** A picked folder's listing with its kinds; a picked file's folder, and a browser without them, answer names. */
export async function listPickedKinds (target: PickedTarget, names: () => Promise<readonly string[]>): Promise<Listed> {
  const { folder } = target
  if (folder === undefined) return { names: await names() }
  const at = target.rel === '' ? undefined : target.rel
  try {
    return listedFrom(await guarded(async () => await (folder.readdir.bind(folder) as unknown as ReaddirKinds)(at, { kinds: true })))
  } catch (error) {
    // In a Worker a picked file is found to be one only when the page is asked, and has no listing of its own there.
    if (!hasNoMethod(error)) throw error
    return { names: await names() }
  }
}

/** Runs one call of `member`, answering false where the browser has none. */
async function ask (member: Member, call: FsCall, run: () => Promise<void>): Promise<boolean> {
  let has = true
  await guarded(async () => {
    try {
      await run()
    } catch (error) {
      if (!hasNoMethod(error)) throw error
      has = false
    }
  }, call)
  if (!has) noteLacking(member)
  return has
}

function askSync (member: Member, call: FsCall, run: () => void): boolean {
  let has = true
  guardedSync(() => {
    try {
      run()
    } catch (error) {
      if (!hasNoMethod(error)) throw error
      has = false
    }
  }, call)
  if (!has) noteLacking(member)
  return has
}

/** The folders above `at`, the nearest first. */
function * above (at: string): Generator<string> {
  // One at a time: the list of them all grows with the square of the path's length.
  for (let end = at.lastIndexOf('/'); end > 0; end = at.lastIndexOf('/', end - 1)) yield at.slice(0, end)
}

const notFound = (error: unknown): boolean => (error as { code?: unknown }).code === 'ENOENT'

const notFolder = (call: FsCall): Error => fsError('ENOTDIR', 'not a directory', call.syscall, call.path === undefined ? undefined : pathText(call.path))

/**
 * Throws ENOTDIR where the missing path `at` goes through a file, as Linux answers and Windows, which says "not found",
 * does not: the nearest folder above that is there decides. Elsewhere `error` is already the answer and nothing is asked.
 */
export async function throughFile (at: string, error: unknown, call: FsCall): Promise<void> {
  if (!onWindows() || !notFound(error)) return
  for (const parent of above(at)) {
    const found = await guarded(async () => await appFs().stat(parent), call).catch(() => undefined)
    if (found === undefined) continue
    if (found.isDirectory) return
    throw notFolder(call)
  }
}

export function throughFileSync (at: string, error: unknown, call: FsCall, api: string): void {
  if (!onWindows() || !notFound(error)) return
  for (const parent of above(at)) {
    let isFolder: boolean
    try {
      isFolder = guardedSync(() => syncFs(api).stat(parent), call).isDirectory
    } catch {
      continue
    }
    if (isFolder) return
    throw notFolder(call)
  }
}

/** A member of the app's own files to call, or `undefined` where there is none. */
function member<K extends 'rmdir' | 'utimes' | 'chmod'> (name: K): ((...args: unknown[]) => Promise<void>) | undefined {
  if (lacks(name)) return undefined
  const fs = appFs() as unknown as Record<string, unknown>
  const found = fs[name]
  return typeof found === 'function' ? (...args) => (found as (...all: unknown[]) => Promise<void>).apply(fs, args) : undefined
}

function memberSync (name: 'rmdir' | 'utimes' | 'chmod', api: string): ((...args: unknown[]) => void) | undefined {
  if (lacks(name)) return undefined
  const fs = syncFs(api) as unknown as Record<string, unknown>
  const found = fs[name]
  return typeof found === 'function' ? (...args) => { (found as (...all: unknown[]) => void).apply(fs, args) } : undefined
}

/** `rmdir` of the app's own folder, one step: false where the browser has none. */
export async function diskRmdir (at: string, call: FsCall): Promise<boolean> {
  const rmdir = member('rmdir')
  return rmdir !== undefined && await ask('rmdir', call, async () => { await rmdir(at) })
}

export function diskRmdirSync (at: string, call: FsCall, api: string): boolean {
  const rmdir = memberSync('rmdir', api)
  return rmdir !== undefined && askSync('rmdir', call, () => { rmdir(at) })
}

/** Node's legacy `rmdir` of a picked path: in one step where the pick's folder has it, else as picked.ts makes it. */
export async function removePickedFolder (target: PickedTarget, call: FsCall): Promise<void> {
  const handle = target.folder
  if (handle !== undefined && target.rel !== '') {
    const rmdir = (handle as { rmdir?: (path: string) => Promise<void> }).rmdir
    if (typeof rmdir === 'function' && await ask('rmdir', call, async () => { await rmdir.call(handle, target.rel) })) return
  }
  await pickedRmdir(target, { recursive: false })
}

/** What a refused date or mode leaves to the record: a value or a place the browser will not set. */
function refused (error: unknown): boolean {
  const code = (error as { orivonCode?: unknown }).orivonCode
  return code === 'invalid' || code === 'denied'
}

/** Sets what the disk can of a file's dates; false where the browser has no `utimes` or refuses these. */
export async function diskUtimes (at: string, times: { atimeMs?: number, mtimeMs?: number }, call: FsCall): Promise<boolean> {
  const utimes = member('utimes')
  if (utimes === undefined || (times.atimeMs === undefined && times.mtimeMs === undefined)) return false
  try {
    return await ask('utimes', call, async () => { await utimes(at, times) })
  } catch (error) {
    if (!refused(error)) throw error
    return false
  }
}

export function diskUtimesSync (at: string, times: { atimeMs?: number, mtimeMs?: number }, call: FsCall, api: string): boolean {
  const utimes = memberSync('utimes', api)
  if (utimes === undefined || (times.atimeMs === undefined && times.mtimeMs === undefined)) return false
  try {
    return askSync('utimes', call, () => { utimes(at, times) })
  } catch (error) {
    if (!refused(error)) throw error
    return false
  }
}

/** Sets the permission bits on the disk; false where the browser has no `chmod` or refuses these. */
export async function diskChmod (at: string, mode: number, call: FsCall): Promise<boolean> {
  const chmod = member('chmod')
  if (chmod === undefined) return false
  try {
    return await ask('chmod', call, async () => { await chmod(at, mode & 0o777) })
  } catch (error) {
    if (!refused(error)) throw error
    return false
  }
}

export function diskChmodSync (at: string, mode: number, call: FsCall, api: string): boolean {
  const chmod = memberSync('chmod', api)
  if (chmod === undefined) return false
  try {
    return askSync('chmod', call, () => { chmod(at, mode & 0o777) })
  } catch (error) {
    if (!refused(error)) throw error
    return false
  }
}
