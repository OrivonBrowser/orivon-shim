// writeFile beyond a path and its bytes: a descriptor or FileHandle as the target, an iterable as the data (the promise
// form only, as in Node), `signal` and `flush`. The plain form is core.ts's one whole-file write; the rest goes through a
// handle. Also the descriptor forms of readFileSync, writeFileSync and appendFileSync.

import { openedHandle, doWriteFile, type WriteFileOptions } from './core.js'
import { NodeFileHandle, isCustomIterable, openHandle, syncHandleOf } from './handle.js'
import { abortError, getOptions, invalidType, validateBoolean } from './arguments.js'
import { pathText, type PathLike } from './paths.js'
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
  const bytes = encode(data, encodingOf(options))
  const handle = syncHandleOf(fd, 'write')
  let written = 0
  while (written < bytes.length) written += handle.write(bytes, written).bytesWritten
  if (typeof options === 'object' && options?.flush === true) handle.sync('fsync')
}
