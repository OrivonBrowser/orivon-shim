// `node:sea` module target (module-map.ts, prefix only: there is no bare `sea`). Node's single executable applications
// embed assets in the binary; an app here is never one, so `isSea()` is false and the four asset functions throw what
// Node's do outside such an application, after the argument checks Node makes first.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

const notSingleExecutable = (): Error => codedError(Error, 'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION', 'Operation cannot be invoked when not in a single-executable application')

function validateString (value: unknown, name: string): void {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
}

export function isSea (): boolean {
  return false
}

export function getRawAsset (key: string): never {
  validateString(key, 'key')
  throw notSingleExecutable()
}

export function getAsset (key: string, encoding?: string): never {
  if (encoding !== undefined) validateString(encoding, 'encoding')
  return getRawAsset(key)
}

// `options` is Node's second parameter, passed to the Blob it builds.
export function getAssetAsBlob (key: string, _options?: BlobPropertyBag): never {
  return getRawAsset(key)
}

export function getAssetKeys (): never {
  throw notSingleExecutable()
}

export default { isSea, getAsset, getRawAsset, getAssetAsBlob, getAssetKeys }
