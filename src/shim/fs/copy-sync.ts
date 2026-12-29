// `copyFileSync` over the synchronous twin (sync-orivon.ts): the same steps and the same failures as copy.ts's `copyFile`,
// made with the twin's calls. A Worker's twin has `open`, so the bytes are streamed through two handles, a chunk at a
// time, as the asynchronous call does; the page's twin has none, so the file is read whole and written whole, and a
// file over 2 MiB is refused there (the limit of every synchronous call on the page).

import { isKeptLinkSync } from './open-links.js'
import { asCopyFileError, copyfileError, copyFileMode, COPYFILE_EXCL, COPYFILE_FICLONE_FORCE, validatedPath } from './copy-arguments.js'
import { toConfinedPath, nameUsed, type PathLike } from './paths.js'
import { isPicked, syncTarget } from './sync-target.js'
import { ancestorOf } from './ancestors.js'
import { openSideSync } from './handle.js'
import { writeByPathSync } from './names.js'
import { assertParentFolderSync, findStatSync } from './core-sync.js'
import type { Found } from './core.js'
import { announceWrite, watchersExist } from './notices.js'
import { READ_CHUNK, sameFile } from './picked.js'
import { settlePlacesSync } from '../../shim-electron/picked-sync.js'
import { noteLarge, PAGE_CAP } from './sync-agent.js'
import { guardedSync, syncFs, type SyncFileHandleWire, type SyncOrivonFs } from './sync-orivon.js'
import { FILE_MODE, keepNewMode, diskModeOf, modeOf } from './modes.js'
import { flushRecordsSync, setRecord } from './records.js'
import { keyOf } from './store-keys.js'
import { ownBytes } from './own-bytes.js'
import { progress } from './progress.js'

const API = 'fs.copyFileSync'

function foundIfExists (path: string): Found | undefined {
  try {
    return findStatSync(path, 'copyfile', API, true)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
}

function streamBytes (reader: SyncFileHandleWire, writer: SyncFileHandleWire, size: number): void {
  let position = 0
  while (position < size) {
    const bytes = reader.read({ position, length: Math.min(READ_CHUNK, size - position) })
    if (bytes.length === 0) return
    for (let written = 0; written < bytes.length;) {
      const count = writer.write({ position: position + written, data: ownBytes(bytes.subarray(written)) })
      written += progress(count, bytes.length - written)
    }
    position += bytes.length
  }
}

/** A close that fails after the copy failed is not the failure to report. */
function closeQuietly (handle: SyncFileHandleWire | undefined): void {
  try { handle?.close() } catch { /* the copy's own failure is the one to report */ }
}

function removeQuietly (fs: SyncOrivonFs, path: string): void {
  try { fs.rm(path) } catch { /* nothing to remove, or nothing that can be */ }
}

function copySync (from: string, to: string, flags: number): void {
  const picked = isPicked(from) || isPicked(to)
  if (!picked) {
    syncFs(API)
    toConfinedPath(from, 'copyfile')
    toConfinedPath(to, 'copyfile')
  }
  const source = findStatSync(from, 'copyfile', API, true)
  // A folder above the app's files is answered here and never reaches orivon.fs, so it is refused before the destination is looked at.
  if (ancestorOf(from) !== undefined) throw copyfileError('EISDIR', from, to)
  // A link at the destination is there, wherever it leads: an exclusive copy makes nothing through it.
  if ((flags & COPYFILE_EXCL) !== 0 && !isPicked(to) && isKeptLinkSync(to, 'copyfile', API)) throw copyfileError('EEXIST', from, to)
  const target = foundIfExists(to)
  if (target !== undefined) {
    if ((flags & COPYFILE_EXCL) !== 0) throw copyfileError('EEXIST', from, to)
    if (target.stat.isDirectory) throw copyfileError('EISDIR', from, to)
    if (picked && !source.stat.isDirectory) settlePlacesSync(source.identity, target.identity, 'copyfile', 'fs.promises.copyFile')
    if (sameFile(source.identity, target.identity)) return
  }
  const written = syncTarget(to, 'copyfile', API)
  const confinedTo = written.at
  const fs = written.fs
  const readFs = syncTarget(from, 'copyfile', API).fs
  const call = { syscall: 'copyfile', path: from, dest: to }
  const exclusive = (flags & COPYFILE_EXCL) !== 0
  const refusal = source.stat.isDirectory ? copyfileError('EISDIR', from, to) : (flags & COPYFILE_FICLONE_FORCE) !== 0 ? copyfileError('ENOTSUP', from, to) : undefined
  const existed = target !== undefined || written.picked || !watchersExist()
  if (target === undefined) assertParentFolderSync(fs, confinedTo, to)
  if (picked || fs.open === undefined) {
    // The page, and a pick: a file refused is made and removed, as libuv makes and removes it, then the whole file is read and written.
    if (refusal !== undefined) {
      // Between two picks the file there may be the source (copy.ts): it is left as it is.
      if (target !== undefined && isPicked(from) && isPicked(to)) throw refusal
      guardedSync(() => { fs.writeFile(confinedTo, new Uint8Array(0)) }, call)
      removeQuietly(fs, confinedTo)
      throw refusal
    }
    const bytes = guardedSync(() => readFs.readFile(source.identity), call)
    writeByPathSync(API, to, confinedTo, bytes, call, (at) => { guardedSync(() => { fs.writeFile(at, bytes) }, call) })
  } else {
    const open = fs.open.bind(fs)
    const reader = source.stat.isDirectory ? undefined : guardedSync(() => open(source.identity, 'r'), call)
    let writer: SyncFileHandleWire
    try {
      writer = openSideSync(to, confinedTo, exclusive ? 'wx' : 'w', call).blocking
    } catch (error) {
      closeQuietly(reader)
      throw error
    }
    try {
      if (refusal !== undefined || reader === undefined) throw refusal ?? copyfileError('EISDIR', from, to)
      streamBytes(reader, writer, source.stat.size)
      writer.close()
      if (source.stat.size > PAGE_CAP) noteLarge()
    } catch (error) {
      closeQuietly(writer)
      closeQuietly(reader)
      removeQuietly(fs, confinedTo)
      throw error
    }
    closeQuietly(reader)
  }
  // A pick keeps no record of times or modes.
  if (written.picked) return
  if (target !== undefined) setRecord(keyOf(target.identity), null)
  const mode = modeOf(source.identity, false, source.stat)
  // A file written over keeps the disk's own mode, so the source's is kept wherever that differs.
  // A new destination was made with the system's umask, which may not be the source's mode.
  const disk = target?.stat ?? (mode === FILE_MODE ? foundIfExists(to)?.stat : undefined)
  if (mode !== (diskModeOf(disk) ?? FILE_MODE)) keepNewMode(confinedTo, mode, disk)
  flushRecordsSync(API)
  announceWrite(confinedTo, existed, nameUsed(to, confinedTo))
}

/** `copyFileSync`; README.md's Design notes, "Copying and temp folders", has what differs from Node. */
export function doCopyFileSync (src: PathLike, dest: PathLike, mode?: unknown): void {
  const from = validatedPath(src, 'src')
  const to = validatedPath(dest, 'dest')
  const flags = copyFileMode(mode)
  try {
    copySync(from, to, flags)
  } catch (error) {
    throw asCopyFileError(error, from, to)
  }
}
