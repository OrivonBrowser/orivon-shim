// `shell.trashItem` of what is in a folder the person picked. A pick has no call that moves a file into the site's own
// folder, so it is copied into the site's trash (`trash.ts`) and only then deleted through the pick. The order is what
// keeps the person's file safe: walk it, copy it in parts, flush, read each copy back against the original, look once
// more that nothing changed, write the entry's info, and only then delete. Whatever fails before the deletion takes the
// unfinished copy away and leaves the original as it was; a deletion that fails half way keeps the copy.
//
// A pick cannot tell a symbolic link from what it points at (`stat` follows it, and there is no `lstat`), so a link that
// stays inside the picked folder is copied as what it points at. The deletion never goes through one: every folder is
// first asked to go without `recursive`, which removes a link and is refused (`ERR_FS_EISDIR`) by a real folder.

import type { DirectoryHandle, FileHandle, FileStat } from '../contracts/handles.js'
import { patience, patiently } from './picked-budget.js'
import type { PickedResolution } from './picked-paths.js'
import { PICKED_ROOT } from './picked-paths.js'
import { infoText, release, reserve, type Reservation, type TrashFile, type TrashFs } from './trash.js'

/** The most read of a file at once. */
const PART = 1024 * 1024
/** Past these the walk stops: a link that points back up makes a tree with no end. */
const MAX_DEPTH = 64
const MAX_ENTRIES = 200_000
/** How many of the names left behind an error lists. */
const NAMED = 5
/** The longest one call on the pick waits for the site's call budget, which a folder of many files meets. */
const WAIT_MS = 30_000

type Node =
  | { readonly rel: string, readonly size: number, readonly mtimeMs: number }
  | { readonly rel: string, readonly children: readonly Node[] }

interface Failure { code?: string, platformCode?: string, message?: string }

const gone = (error: unknown): boolean => {
  const { code, platformCode } = error as Failure
  return code === 'notFound' || code === 'ENOENT' || platformCode === 'ENOENT'
}

/** A path the system gives up on, which a link pointing back up makes. macOS does so before `MAX_DEPTH` is reached. */
const endless = (error: unknown): boolean => {
  const { code, platformCode } = error as Failure
  return [code, platformCode].some((value) => value === 'ELOOP' || value === 'ENAMETOOLONG')
}

const tooDeep = (rel: string, cause?: unknown): Error => new Error(`${rel} is nested too deep to copy (a link may point back up)`, { cause })

/** A real folder's refusal of an `rm` without `recursive`. */
const isFolder = (error: unknown): boolean => {
  const { code, platformCode } = error as Failure
  return [code, platformCode].some((value) => value === 'ERR_FS_EISDIR' || value === 'EISDIR')
}

const reasonOf = (error: unknown): string => {
  const { platformCode, message } = error as Failure
  return `${platformCode === undefined ? '' : `${platformCode}: `}${message ?? String(error)}`
}

const nameOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)

/** The calls made here on the pick, each asked again while the browser answers that the site is calling too often. */
function patient (folder: DirectoryHandle): DirectoryHandle {
  const call = async <T>(run: () => Promise<T>): Promise<T> => await patiently(patience(WAIT_MS), run)
  return {
    stat: async (path?: string) => await call(async () => await folder.stat(path)),
    readdir: async (path?: string) => await call(async () => await folder.readdir(path)),
    rm: async (path: string, opts?: { recursive?: boolean }) => { await call(async () => { await folder.rm(path, opts) }) },
    // `undefined` on a browser without it.
    ...(typeof folder.rmdir === 'function' ? { rmdir: async (path: string) => { await call(async () => { await folder.rmdir(path) }) } } : {}),
    open: async (path: string, flags: string) => {
      const file = await call(async () => await folder.open(path, flags))
      return {
        read: async (opts: Parameters<FileHandle['read']>[0]) => await call(async () => await file.read(opts)),
        close: async () => { await call(async () => { await file.close() }) }
      } as FileHandle
    }
  } as DirectoryHandle
}

async function walk (folder: DirectoryHandle, rel: string, depth = 0, seen = { count: 0 }): Promise<Node> {
  let stat: FileStat
  try {
    stat = await folder.stat(rel)
  } catch (error) {
    if (depth === 0 && gone(error)) throw new Error(`ENOENT: no such file or directory, ${rel}`, { cause: error })
    if (endless(error)) throw tooDeep(rel, error)
    throw new Error(`${rel} cannot be read, so it cannot be copied (a link that leads nowhere or out of the picked folder, ` +
      `or something that is being removed): ${reasonOf(error)}`, { cause: error })
  }
  if (++seen.count > MAX_ENTRIES) throw new Error(`there are more than ${String(MAX_ENTRIES)} files and folders to copy (a link may point back up)`)
  if (stat.isFile) return { rel, size: stat.size, mtimeMs: stat.mtimeMs }
  if (!stat.isDirectory) throw new Error(`${rel} is neither a file nor a folder, and cannot be copied`)
  if (depth >= MAX_DEPTH) throw tooDeep(rel)
  const children: Node[] = []
  for (const name of [...await folder.readdir(rel)].sort()) children.push(await walk(folder, `${rel}/${name}`, depth + 1, seen))
  return { rel, children }
}

const changed = (rel: string): Error => new Error(`${rel} changed while it was being copied`)

async function writeAll (copy: TrashFile, data: Uint8Array, position: number): Promise<void> {
  for (let done = 0; done < data.length;) {
    const { bytesWritten } = await copy.write(data, done, data.length - done, position + done)
    if (!(bytesWritten > 0)) throw new Error('the copy could not be written')
    done += bytesWritten
  }
}

/** `true` when the `original.length` bytes of the copy at `position` are the original's. */
async function holds (copy: TrashFile, original: Uint8Array, position: number, buffer: Uint8Array): Promise<boolean> {
  for (let done = 0; done < original.length;) {
    const { bytesRead } = await copy.read(buffer, done, original.length - done, position + done)
    if (!(bytesRead > 0)) return false
    done += bytesRead
  }
  return original.every((byte, index) => buffer[index] === byte)
}

/** Copies the file at `node` into `out`, which it closes, reads the copy back against it, and looks that it did not change. */
async function copyFile (folder: DirectoryHandle, node: Extract<Node, { size: number }>, fs: TrashFs, to: string, out: TrashFile,
  buffer: Uint8Array): Promise<void> {
  const { rel, size, mtimeMs } = node
  let open: TrashFile | undefined = out
  try {
    const input = await folder.open(rel, 'r')
    try {
      const part = async (at: number): Promise<Uint8Array> => {
        const bytes = await input.read({ position: at, length: Math.min(PART, size - at) })
        if (bytes.length === 0) throw changed(rel)
        return bytes
      }
      for (let at = 0; at < size;) {
        const bytes = await part(at)
        await writeAll(out, bytes, at)
        at += bytes.length
      }
      await out.sync()
      open = undefined
      await out.close()
      const copy = open = await fs.open(to, 'r')
      if ((await copy.stat()).size !== size) throw new Error(`the copy of ${rel} is not the size of the original`)
      for (let at = 0; at < size;) {
        const bytes = await part(at)
        if (!await holds(copy, bytes, at, buffer)) throw new Error(`the copy of ${rel} does not read back as the original`)
        at += bytes.length
      }
    } finally {
      await input.close()
    }
    const after = await folder.stat(rel)
    if (after.size !== size || after.mtimeMs !== mtimeMs) throw changed(rel)
  } finally {
    await open?.close()
  }
}

async function copyInto (folder: DirectoryHandle, node: Node, fs: TrashFs, to: string, buffer: Uint8Array): Promise<void> {
  if ('size' in node) {
    await copyFile(folder, node, fs, to, await fs.open(to, 'wx'), buffer)
    return
  }
  // The entry's own folder is made by `claim`; a name the trash cannot hold twice fails here, never merges.
  for (const child of node.children) {
    const at = `${to}/${nameOf(child.rel)}`
    if ('children' in child) await fs.mkdir(at, { recursive: false })
    await copyInto(folder, child, fs, at, buffer)
  }
}

/** Deletes what was copied, and nothing else: a file that changed, or a folder something appeared in, stops it. */
async function remove (folder: DirectoryHandle, node: Node): Promise<void> {
  const { rel } = node
  if ('size' in node) {
    let now: FileStat | undefined
    try {
      now = await folder.stat(rel)
    } catch (error) {
      // A link to a file already deleted answers nothing, and is itself still to go.
      if (!gone(error)) throw error
    }
    if (now !== undefined && (!now.isFile || now.size !== node.size || now.mtimeMs !== node.mtimeMs)) throw changed(rel)
    await folder.rm(rel).catch((error: unknown) => { if (!gone(error)) throw error })
    return
  }
  try {
    await folder.rm(rel)
    return
  } catch (error) {
    if (gone(error)) return
    if (!isFolder(error)) throw error
  }
  for (const child of node.children) await remove(folder, child)
  const [appeared] = await folder.readdir(rel)
  if (appeared !== undefined) throw new Error(`${rel}/${appeared} was not copied, so its folder is kept`)
  await removeEmptied(folder, rel)
}

/** `rmdir` takes a folder only while it is empty, so a file made in between is never deleted uncopied. */
async function removeEmptied (folder: DirectoryHandle, rel: string): Promise<void> {
  if (typeof folder.rmdir === 'function') {
    try {
      await folder.rmdir(rel)
      return
    } catch (error) {
      // A Worker's handle names every call, and fails the ones the page's does not have.
      if (!String((error as Failure).message).includes('has no method')) throw error
    }
  }
  await folder.rm(rel, { recursive: true })
}

/** The files, and empty folders, of `node` that are still in the pick. */
async function left (folder: DirectoryHandle, node: Node): Promise<string[]> {
  if ('children' in node && node.children.length > 0) {
    const names: string[] = []
    for (const child of node.children) names.push(...await left(folder, child))
    return names
  }
  return await folder.stat(node.rel).then(() => [node.rel], (error: unknown) => gone(error) ? [] : [node.rel])
}

async function deletionFailure (folder: DirectoryHandle, plan: Node, reserved: Reservation, error: unknown): Promise<Error> {
  const names = await left(folder, plan)
  const more = names.length > NAMED ? ` and ${String(names.length - NAMED)} more` : ''
  const still = names.length === 0 ? '' : `; still there: ${names.slice(0, NAMED).join(', ')}${more}`
  return new Error(`not all of it could be deleted (${reasonOf(error)})${still}. A whole copy is in the trash at ${reserved.files}`, { cause: error })
}

/** The folder handle and the path in it, or why this picked path cannot be deleted. */
function target (picked: PickedResolution, path: string): { folder: DirectoryHandle, id: string, rel: string } {
  if (picked.status === 'list') throw new Error(`${path} names no file`)
  if (picked.status === 'stale') {
    throw new Error(`the pick behind ${path} did not survive a reload, or was revoked: ask the person to pick it again`)
  }
  const { entry, relative } = picked
  if (entry.kind === 'file') {
    throw new Error(`${path} was picked by itself, and the browser gives no call that deletes it: only what is in a picked folder can go to the trash`)
  }
  if (relative === '') throw new Error(`${path} is the picked folder itself, which cannot be removed: only what is in it`)
  return { folder: patient(entry.handle), id: entry.id, rel: relative }
}

/** Copies `path` into the trash `prepare` answers, then deletes it through its pick. */
export async function trashPicked (fs: TrashFs, prepare: () => Promise<string>, picked: PickedResolution, path: string): Promise<void> {
  const { folder, id, rel } = target(picked, path)
  const plan = await walk(folder, rel)
  const trash = await prepare()
  const original = `${PICKED_ROOT}/${id}/${rel}`
  const buffer = new Uint8Array(PART)
  const reserved = await reserve(fs, trash, nameOf(rel), infoText(original, true), async (files) => {
    if ('size' in plan) return await fs.open(files, 'wx')
    await fs.mkdir(files, { recursive: false })
    return undefined
  })
  try {
    if ('size' in plan) await copyFile(folder, plan, fs, reserved.files, reserved.claimed as TrashFile, buffer)
    else await copyInto(folder, plan, fs, reserved.files, buffer)
    if (JSON.stringify(await walk(folder, rel)) !== JSON.stringify(plan)) throw changed(rel)
    await fs.writeFile(reserved.info, infoText(original), { flag: 'w', flush: true })
  } catch (error) {
    // Best effort: what cannot be removed stays marked unfinished, and goes with the old entries.
    await fs.rm(reserved.files, { recursive: true, force: true }).catch(() => {})
    await release(fs, reserved).catch(() => {})
    throw error
  }
  try {
    await remove(folder, plan)
  } catch (error) {
    throw await deletionFailure(folder, plan, reserved, error)
  }
}
