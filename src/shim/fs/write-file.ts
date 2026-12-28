// writeFile beyond a path and its bytes: a descriptor or FileHandle as the target, an iterable as the data (the promise
// form only, as in Node), `signal` and `flush`. The plain form is core.ts's one whole-file write; the rest goes through a
// handle. Also the descriptor forms of readFileSync, writeFileSync and appendFileSync.

import { openedHandle, doWriteFile, type WriteFileOptions } from './core.js'
import { NodeFileHandle, isCustomIterable, openHandle, openHandleSync, syncHandleOf } from './handle.js'
import { doAppendFileSync, doWriteFileSync } from './core-sync.js'
import { syncFsHasOpen } from './sync-orivon.js'
import { abortError, getOptions, invalidType, validateBoolean } from './arguments.js'
import { pathText, type PathLike } from './paths.js'
import { progress } from './progress.js'
import { encode, encodingOf } from '../encoding.js'
import { toBytesJoined } from '../stream-bytes.js'
import { READ_CHUNK } from './picked.js'

export type WriteTarget = PathLike | number | NodeFileHandle

export interface WriteRequest {
  readonly options: WriteFileOptions
  readonly flush: boolean
  readonly iterable: boolean
}

/** Node's checks of `writeFile` before anything is touched: the options, `flush` and the data's type, and a path's. */
export function prepareWriteFile (target: WriteTarget, data: unknown, options: unknown, iterables: boolean): WriteRequest {
  if (typeof target !== 'number' && !(target instanceof NodeFileHandle)) pathText(target)
  const given = getOptions(options, { encoding: 'utf8', flag: 'w' } as WriteFileOptions) as WriteFileOptions
  const flush = given.flush ?? false
  validateBoolean(flush, 'options.flush')
  const iterable = iterables && isCustomIterable(data)
  if (!iterable && typeof data !== 'string' && !ArrayBuffer.isView(data)) throw invalidType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
  return { options: given, flush, iterable }
}

/** A descriptor or a FileHandle is written from where it stands; a path is opened with the flag, `w` if none. */
export async function writeFilePrepared (target: WriteTarget, data: unknown, request: WriteRequest): Promise<void> {
  const { options, flush, iterable } = request
  const { signal, encoding } = options
  if (signal?.aborted === true) throw abortError(signal)
  if (typeof target !== 'number' && !(target instanceof NodeFileHandle)) {
    if (!iterable && signal === undefined && !flush) { await doWriteFile(target, data, options); return }
    const handle = await openHandle(target, options.flag || 'w', options.mode)
    try {
      await writeInto(handle, data, { encoding, signal }, flush)
    } catch (error) {
      await handle.close().catch(() => {})
      throw error
    }
    await handle.close()
    return
  }
  await writeInto(openedHandle(target, 'write'), data, { encoding, signal }, flush)
}

async function writeInto (handle: NodeFileHandle, data: unknown, options: unknown, flush: boolean): Promise<void> {
  await handle.writeFile(data, options)
  if (flush) await handle.sync()
}

/** `readFileSync(fd)`: from where the descriptor stands to the end. */
export function readDescriptorSync (fd: number): Uint8Array {
  const handle = syncHandleOf(fd, 'read')
  const chunk = new Uint8Array(READ_CHUNK)
  const parts: Uint8Array[] = []
  for (;;) {
    const { bytesRead } = handle.read(chunk, 0, READ_CHUNK)
    if (bytesRead === 0) return toBytesJoined(parts)
    parts.push(chunk.slice(0, bytesRead))
  }
}

/** `writeFileSync(fd, data)` and `appendFileSync(fd, data)`: every byte at the descriptor's position. */
export function writeDescriptorSync (fd: number, data: unknown, options: WriteFileOptions | string | null | undefined): void {
  const flush = flushOf(options)
  assertData(data)
  const bytes = encode(data, encodingOf(options))
  writeAllSync(syncHandleOf(fd, 'write'), bytes)
  if (flush) syncHandleOf(fd, 'fsync').sync('fsync')
}

/** Node's check of the data of a `*Sync` write: a string or a view. */
function assertData (data: unknown): void {
  if (typeof data !== 'string' && !ArrayBuffer.isView(data)) throw invalidType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
}

function flushOf (options: WriteFileOptions | string | null | undefined): boolean {
  const flush = (typeof options === 'object' && options !== null ? options.flush : undefined) ?? false
  validateBoolean(flush, 'options.flush')
  return flush as boolean
}

function writeAllSync (handle: { write: (buffer: Uint8Array, offset: number) => { bytesWritten: number } }, bytes: Uint8Array): void {
  let written = 0
  while (written < bytes.length) written += progress(handle.write(bytes, written).bytesWritten, bytes.length - written)
}

/**
 * `writeFileSync` and `appendFileSync` of a path. With `flush` and a channel that holds a file open the bytes go through a
 * handle, which is synced; on a page the whole-file write is all there is.
 */
export function writePathSync (path: PathLike, data: unknown, options: WriteFileOptions | string | null | undefined, flag: 'w' | 'a'): void {
  const flush = flushOf(options)
  assertData(data)
  if (flush && syncFsHasOpen()) {
    const bytes = encode(data, encodingOf(options))
    const handle = openHandleSync(path, (options as WriteFileOptions).flag || flag, (options as WriteFileOptions).mode)
    try {
      writeAllSync(handle, bytes)
      handle.sync('fsync')
    } finally {
      handle.close()
    }
    return
  }
  if (flag === 'w') doWriteFileSync(path, data, options)
  else doAppendFileSync(path, data, options)
}

/** `readFileSync` with a flag beside `r`: the file is opened with it, as Node opens it (an `a+` makes it). */
export function readFlaggedSync (path: PathLike, flag: string | number): Uint8Array {
  const handle = openHandleSync(path, flag)
  try {
    return readDescriptorSync(handle.fd)
  } finally {
    handle.close()
  }
}
