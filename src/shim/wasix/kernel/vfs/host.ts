// Every orivon.fs call the file system makes, queued and asked again as the rest of the shim's fs is: a program that
// opens thousands of files waits for the broker's call budget, it never sees a refusal for it.

import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { fsQueue, retryLimitedInLine } from '../../../limit-retry.js'
import type { WasiFs } from '../../../wasi/context.js'
import { isErrno } from './errno.js'

export async function ask<T> (run: () => Promise<T>): Promise<T> {
  return await fsQueue(async () => await retryLimitedInLine(run))
}

/** The entry at `key`, or undefined when nothing is there. */
export async function statIfPresent (fs: WasiFs, key: string): Promise<FileStat | undefined> {
  try {
    return await ask(async () => await fs.stat(key))
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return undefined
    throw error
  }
}

export async function openHandleAt (fs: WasiFs, key: string, flags: string): Promise<FileHandle> {
  return await ask(async () => await fs.open(key, flags))
}
