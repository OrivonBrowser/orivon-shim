// The async core of `copyFile` and `mkdtemp` (callback and promise forms alike). `copyFile` streams the bytes
// through two handles and makes the checks and the failures of libuv's copy, in its order. `cp` is in cp.ts.
// README.md's Design notes, "Copying and temp folders", has the limits.

import { Buffer } from 'buffer'
import { doMkdir, doUnlink, findStat, linkTargetResult, type Found } from './core.js'
import { assertMkdtempPrefix, MKDTEMP_ATTEMPTS, mkdtempArguments, randomSuffix } from './core-sync.js'
import { asCopyFileError, copyfileError, copyFileMode, COPYFILE_EXCL, COPYFILE_FICLONE_FORCE, validatedPath } from './copy-arguments.js'
import { confine, fsError, type PathLike } from './paths.js'
import { ancestorOf } from './ancestors.js'
import { openHandle, type NodeFileHandle } from './handle.js'
import { isPicked } from './sync-target.js'
import { learnCopyPlaces, READ_CHUNK, sameFile } from './picked.js'
import { FILE_MODE, keepNewMode, diskModeOf, modeOf } from './modes.js'
import { flushRecords, setRecord } from './records.js'
import { keyOf } from './store-keys.js'
import { progress } from './progress.js'

/** What a stat finds at `path`, or `undefined` when nothing is there. */
async function foundIfExists (path: string): Promise<Found | undefined> {
  try {
    return await findStat(path, 'copyfile', true)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
}

/** The bytes of `reader` from 0 to `size`, written to `writer` at the same positions, one chunk at a time. A file that is shorter than it was said to be ends the copy. Answers how many were written. */
async function streamBytes (reader: NodeFileHandle, writer: NodeFileHandle, size: number): Promise<number> {
  const chunk = new Uint8Array(Math.min(size, READ_CHUNK))
  let position = 0
  while (position < size) {
    const { bytesRead } = await reader.read(chunk, 0, Math.min(chunk.length, size - position), position)
    if (bytesRead === 0) return position
    for (let written = 0; written < bytesRead;) {
      const { bytesWritten } = await writer.write(chunk, written, bytesRead - written, position + written)
      written += progress(bytesWritten, bytesRead - written)
    }
    position += bytesRead
  }
  return position
}

/** A close that fails after the copy failed is not the failure to report. */
async function closeQuietly (handle: NodeFileHandle | undefined): Promise<void> {
  await handle?.close().catch(() => {})
}

/**
 * libuv's copy, step for step: the source is stat-ed (a missing one is ENOENT), a destination that exists is EEXIST under
 * the exclusive mode and EISDIR when it is a folder, and the same file is left as it is. Then the destination is opened
 * (made, or emptied), and a source that is a folder (EISDIR) or the forced clone (ENOTSUP: nothing here can clone) fails
 * after that, which removes the destination, the one that was there before as well: libuv removes whatever it opened
 * once the copy has failed. The bytes go over two handles, so a file is never held whole.
 */
async function copyThroughHandles (from: string, to: string, flags: number): Promise<void> {
  const source = await findStat(from, 'copyfile', true)
  // A folder above the app's files is answered here and never reaches orivon.fs, so it is refused before the destination is looked at.
  if (ancestorOf(from) !== undefined) throw copyfileError('EISDIR', from, to)
  const target = await foundIfExists(to)
  if (target !== undefined) {
    if ((flags & COPYFILE_EXCL) !== 0) throw copyfileError('EEXIST', from, to)
    if (target.stat.isDirectory) throw copyfileError('EISDIR', from, to)
    if (!source.stat.isDirectory && isPicked(from) && isPicked(to)) await learnCopyPlaces(from, to, false)
    if (sameFile(source.identity, target.identity)) return
  }
  // Two picks may be one place where that cannot be found out (a picked file, a folder that cannot be written): a picked
  // file written over from another pick is written in place and cut to length, never emptied first and never removed.
  const mayBeItself = target !== undefined && !source.stat.isDirectory && isPicked(from) && isPicked(to)
  const reader = source.stat.isDirectory ? undefined : await openHandle(from, 'r')
  let writer: NodeFileHandle
  try {
    writer = await openHandle(to, mayBeItself ? 'r+' : (flags & COPYFILE_EXCL) !== 0 ? 'wx' : 'w')
  } catch (error) {
    await closeQuietly(reader)
    throw error
  }
  try {
    if (reader === undefined) throw copyfileError('EISDIR', from, to)
    if ((flags & COPYFILE_FICLONE_FORCE) !== 0) throw copyfileError('ENOTSUP', from, to)
    const copied = await streamBytes(reader, writer, source.stat.size)
    if (mayBeItself) await writer.truncate(copied)
    await writer.close()
  } catch (error) {
    await closeQuietly(writer)
    await closeQuietly(reader)
    if (!mayBeItself) await doUnlink(to).catch(() => {})
    throw error
  }
  await closeQuietly(reader)
  // A pick keeps no record of times or modes.
  if (isPicked(to)) return
  // libuv gives the destination the source's mode, and a file written over starts its times again.
  if (target !== undefined) setRecord(keyOf(target.identity), null)
  const mode = modeOf(source.identity, false, source.stat)
  // A file written over keeps the disk's own mode, so the source's is kept wherever that differs.
  // A new destination was made with the system's umask, which may not be the source's mode.
  const disk = target?.stat ?? (mode === FILE_MODE ? (await foundIfExists(to))?.stat : undefined)
  if (mode !== (diskModeOf(disk) ?? FILE_MODE)) keepNewMode(await confine(to, 'copyfile'), mode, disk)
  await flushRecords()
}

/**
 * `copyFile`: the destination is made or emptied and the bytes are streamed into it, a chunk at a time, through the
 * source's and the destination's handles. Not atomic: a failure part way removes the destination, as Node's does. The
 * modes: `COPYFILE_EXCL` fails EEXIST, `COPYFILE_FICLONE` copies as Node does where it cannot clone, and
 * `COPYFILE_FICLONE_FORCE` fails ENOTSUP, as on a volume with no clones.
 */
export async function doCopyFile (src: PathLike, dest: PathLike, mode?: unknown): Promise<void> {
  const from = validatedPath(src, 'src')
  const to = validatedPath(dest, 'dest')
  const flags = copyFileMode(mode)
  try {
    await copyThroughHandles(from, to, flags)
  } catch (error) {
    throw asCopyFileError(error, from, to)
  }
}

/** `prefix` plus six random characters, made as a new folder; a name already taken is redrawn. The parent must exist (ENOENT otherwise), as in Node. Its errors name `mkdtemp` and the name that was tried, as Node's callback and promise forms do (the synchronous form names the template, core-sync.ts). */
export async function doMkdtemp (prefix: PathLike, options?: unknown): Promise<string | Buffer> {
  const { text, encoding } = mkdtempArguments(prefix, options)
  assertMkdtempPrefix(text)
  let last = `${text}XXXXXX`
  for (let attempt = 0; attempt < MKDTEMP_ATTEMPTS; attempt++) {
    const path = `${text}${randomSuffix()}`
    last = path
    try {
      await doMkdir(path, { mode: 0o700 }, { syscall: 'mkdtemp', path })
      return linkTargetResult(path, encoding)
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
  throw fsError('EEXIST', 'file already exists', 'mkdtemp', last)
}
