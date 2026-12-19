// fs.openAsBlob: a Blob of a file's bytes. Node's Blob is backed by the file and reads it when the Blob is read; orivon.fs
// has no such handle, so the file is read when the call is made and the Blob holds the bytes (README.md's Design notes).

import { codedError } from '../node-errors.js'
import { doReadFile } from './core.js'
import type { PathLike } from './errors.js'
import { validateObject, validateString, validatedPath } from './validators.js'

export interface OpenAsBlobOptions { type?: string }

/** The failures that mean there is no file to open: Node names them as one, `Unable to open file as blob`. */
const NO_FILE = new Set(['ENOENT', 'ENOTDIR'])

/**
 * `fs.openAsBlob(path[, options])`. The arguments are checked as Node checks them, before anything is read. `options.type`
 * is the Blob's type, kept as the browser's Blob keeps one (lower case, empty when it holds a character outside printable
 * ASCII).
 */
export function openAsBlob (path: PathLike, options: OpenAsBlobOptions = {}): Promise<Blob> {
  validateObject(options, 'options')
  const type = options.type || ''
  validateString(type, 'options.type')
  const checked = validatedPath(path)
  return read(checked, type)
}

async function read (path: PathLike, type: string): Promise<Blob> {
  let bytes: Uint8Array
  try {
    bytes = await doReadFile(path, null) as Uint8Array
  } catch (error) {
    if (NO_FILE.has((error as { code?: string }).code ?? '')) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Unable to open file as blob')
    throw error
  }
  return new Blob([bytes as BlobPart], { type })
}
