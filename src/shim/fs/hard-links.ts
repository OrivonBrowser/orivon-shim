// link, linkSync and fs.promises.link over the store (links.ts). orivon.fs has no hard link, so the bytes move to a
// hidden file in the store's folder, and each name becomes an empty file whose entry leads there: a write through one name
// is seen through the others and `lstat` answers the data file with the number of names. A removal that leaves one name
// moves the bytes back under it (links.ts). A symbolic link linked again gets a second name with the same target.
//
// The order keeps the bytes reachable if the tab dies in the middle: the source's entry is written first (it leads
// nowhere while the source still holds its bytes), then the file is renamed to the hidden one (which the entry leads to),
// then the empty file is made at the source. A realm that reads the store makes a missing empty file again.

import { dirname } from 'path/posix'
import { getOrivon } from '../orivon-global.js'
import { callbackArgument, validatedPath } from './argument-checks.js'
import { confine, confineSync, fsError, guarded, pathText, type NodeFsError, type PathLike } from './paths.js'
import { ancestorOf } from './ancestors.js'
import { isRootPath } from './root.js'
import {
  announceLink, entryAt, flushTable, flushTableSync, linkTargetOf, linkTargetOfSync, makeLink, makeLinkSync, dropLink,
  putLink, putLinkSync, storedEntry, storedEntrySync, type Link
} from './links.js'
import { moveTimes } from './times.js'
import { flushRecords, flushRecordsSync, loadRecords } from './records.js'
import { dataKeyOf, keyOf } from './store-keys.js'
import { announce } from './notices.js'
import { guardedSync, syncFs, type SyncOrivonFs } from './sync-orivon.js'
import { pickedTarget } from './picked.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { fromEventLoop } from '../uncaught.js'
import type { FileStat } from '../../contracts/handles.js'
import type { NodeCallback } from './handle.js'

/** How long a `link` waits for a realm that is converting the same source, before it finishes the work itself. */
const WAITS = 20
const WAIT_MS = 50

const missing = (from: string, to: string): NodeFsError => fsError('ENOENT', 'no such file or directory', 'link', from, to)
const taken = (from: string, to: string): NodeFsError => fsError('EEXIST', 'file already exists', 'link', from, to)
/** Node's answer for a hard link to a folder. */
const refusal = (from: string, to: string): NodeFsError => fsError('EPERM', 'operation not permitted', 'link', from, to)
const otherDevice = (from: string, to: string): NodeFsError => fsError('EXDEV', 'cross-device link not permitted', 'link', from, to)

const newId = (): string => [...globalThis.crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

const groupOf = (id: string): Link => ({ target: `${VIRTUAL_ROOT}/${dataKeyOf(id)}`, hard: id })

const absentAsUndefined = (error: unknown): undefined => {
  if ((error as { code?: string }).code === 'ENOENT') return undefined
  throw error
}

const callOf = (from: string, to: string): { syscall: string, path: string, dest: string } => ({ syscall: 'link', path: from, dest: to })

/** Node's order: the source must exist, the destination be free in a folder that exists, and the source be no folder. */
export async function doLink (existingPath: PathLike, newPath: PathLike): Promise<void> {
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  const [from, to] = [pathText(existingPath), pathText(newPath)]
  if (resolvePickedPath(from) !== undefined || resolvePickedPath(to) !== undefined) {
    pickedTarget(existingPath, 'link')
    throw otherDevice(from, to)
  }
  const call = callOf(from, to)
  const statOf = async (at: string): Promise<FileStat | undefined> => await guarded(async () => await getOrivon().fs.stat(at), call).catch(absentAsUndefined)
  const source = ancestorOf(from) === undefined ? await confine(existingPath, 'link', false) : '.'
  const found = isRootPath(source) ? undefined : await statOf(source)
  if (!isRootPath(source) && found === undefined) throw missing(from, to)
  if (ancestorOf(to) !== undefined) throw taken(from, to)
  const target = await confine(newPath, 'link', false)
  if (isRootPath(target) || await statOf(target) !== undefined) throw taken(from, to)
  const folder = dirname(target)
  if (!isRootPath(folder)) {
    const parent = await statOf(folder)
    if (parent === undefined) throw missing(from, to)
    if (!parent.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'link', from, to)
  }
  if (found === undefined || found.isDirectory) throw refusal(from, to)
  const name = keyOf(target)
  for (let attempt = 0, at: FileStat | undefined = found; ; attempt += 1, at = await statOf(source)) {
    if (at === undefined) throw missing(from, to)
    const group = await convert(keyOf(source), at, statOf, call)
    if (!await makeLink(name, group.target, group)) throw taken(from, to)
    if (group.soft === true || await statOf(dataKeyOf(group.hard as string)) !== undefined) break
    // Another realm removed the other name and moved the bytes back while this one was linking.
    dropLink(name)
    await flushTable()
    if (attempt === 2) throw missing(from, to)
  }
  try {
    await guarded(async () => { await (await getOrivon().fs.open(target, 'wx')).close() }, call)
  } catch (error) {
    if ((await statOf(target))?.size !== 0) {
      dropLink(name)
      await flushTable().catch(() => {})
      throw error
    }
  }
  announceLink(name)
  announce(target, 'rename')
}

/** The group `source` belongs to, made of it when it has none. */
async function convert (source: string, found: FileStat, statOf: (at: string) => Promise<FileStat | undefined>, call: ReturnType<typeof callOf>): Promise<Link> {
  const symbolic = await linkTargetOf(source, found)
  const held = entryAt(source)
  if (held?.hard !== undefined) return held
  if (symbolic !== undefined && held !== undefined) {
    const group = { target: held.target, hard: newId(), soft: true }
    await putLink(source, group)
    return group
  }
  let group = groupOf(newId())
  if (!await makeLink(source, group.target, group)) {
    // Another realm wrote an entry for the source: it is converting it, or left it half done.
    const other = await storedEntry(source)
    if (other?.hard !== undefined && other.soft !== true) group = other
    for (let wait = 0; wait < WAITS && await statOf(dataKeyOf(group.hard as string)) === undefined; wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS))
    }
  }
  const data = dataKeyOf(group.hard as string)
  if (await statOf(data) === undefined) {
    await loadRecords()
    await guarded(async () => { await getOrivon().fs.rename(source, data) }, call)
    moveTimes(source, data)
    await flushRecords()
  }
  await guarded(async () => { await (await getOrivon().fs.open(source, 'wx')).close() }, call).catch((error: { code?: string }) => {
    if (error.code !== 'EEXIST') throw error
  })
  await putLink(source, group)
  return group
}

export function link (existingPath: PathLike, newPath: PathLike, callback: NodeCallback<void>): void {
  const done = callbackArgument<NodeCallback<void>>(callback)
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  doLink(existingPath, newPath).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/** An empty file made where none is; the page's twin has no `open`, so there it is written. */
function makeEmpty (fs: SyncOrivonFs, at: string, call: ReturnType<typeof callOf>): void {
  guardedSync(() => {
    if (fs.open === undefined) fs.writeFile(at, new Uint8Array(0))
    else fs.open(at, 'wx').close()
  }, call)
}

/** `doLink`, blocking. */
export function linkSync (existingPath: PathLike, newPath: PathLike): void {
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  const [from, to] = [pathText(existingPath), pathText(newPath)]
  if (resolvePickedPath(from) !== undefined || resolvePickedPath(to) !== undefined) throw otherDevice(from, to)
  const api = 'fs.linkSync'
  const call = callOf(from, to)
  const statOf = (at: string): FileStat | undefined => {
    try {
      return guardedSync(() => syncFs(api).stat(at), call)
    } catch (error) {
      return absentAsUndefined(error)
    }
  }
  const source = ancestorOf(from) === undefined ? confineSync(existingPath, 'link', api, false) : '.'
  const found = isRootPath(source) ? undefined : statOf(source)
  if (!isRootPath(source) && found === undefined) throw missing(from, to)
  if (ancestorOf(to) !== undefined) throw taken(from, to)
  const target = confineSync(newPath, 'link', api, false)
  if (isRootPath(target) || statOf(target) !== undefined) throw taken(from, to)
  const folder = dirname(target)
  if (!isRootPath(folder)) {
    const parent = statOf(folder)
    if (parent === undefined) throw missing(from, to)
    if (!parent.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'link', from, to)
  }
  if (found === undefined || found.isDirectory) throw refusal(from, to)
  const name = keyOf(target)
  for (let attempt = 0, at: FileStat | undefined = found; ; attempt += 1, at = statOf(source)) {
    if (at === undefined) throw missing(from, to)
    const group = convertSync(keyOf(source), at, statOf, call)
    if (!makeLinkSync(api, name, group.target, group)) throw taken(from, to)
    if (group.soft === true || statOf(dataKeyOf(group.hard as string)) !== undefined) break
    dropLink(name)
    flushTableSync(api)
    if (attempt === 2) throw missing(from, to)
  }
  try {
    makeEmpty(syncFs(api), target, call)
  } catch (error) {
    if (statOf(target)?.size !== 0) {
      dropLink(name)
      try { flushTableSync(api) } catch { /* kept for the next write of the table */ }
      throw error
    }
  }
  announceLink(name)
  announce(target, 'rename')
}

/** `convert`, blocking: a page cannot wait for another realm, so it finishes a half-done conversion itself. */
function convertSync (source: string, found: FileStat, statOf: (at: string) => FileStat | undefined, call: ReturnType<typeof callOf>): Link {
  const api = 'fs.linkSync'
  const symbolic = linkTargetOfSync(source, found)
  const held = entryAt(source)
  if (held?.hard !== undefined) return held
  if (symbolic !== undefined && held !== undefined) {
    const group = { target: held.target, hard: newId(), soft: true }
    putLinkSync(api, source, group)
    return group
  }
  let group = groupOf(newId())
  if (!makeLinkSync(api, source, group.target, group)) {
    const other = storedEntrySync(api, source)
    if (other?.hard !== undefined && other.soft !== true) group = other
  }
  const fs = syncFs(api)
  const data = dataKeyOf(group.hard as string)
  if (statOf(data) === undefined) {
    guardedSync(() => { fs.rename(source, data) }, call)
    moveTimes(source, data)
    flushRecordsSync(api)
  }
  if (statOf(source) === undefined) makeEmpty(fs, source, call)
  putLinkSync(api, source, group)
  return group
}
