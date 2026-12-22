// mkdtempDisposableSync and fs.promises.mkdtempDisposable: `mkdtemp`, and an object holding the folder's `path`, a
// `remove` that takes the folder and everything in it (silently, when it is already gone) and `[Symbol.dispose]` or
// `[Symbol.asyncDispose]` doing the same, so `using` and `await using` clean up. The folder is made as `mkdtemp` makes
// it, so its name and its errors are `mkdtemp`'s. Node 24.11.1 resolves the made path with `path.resolve`, which
// refuses a Buffer after the folder exists: `encoding: 'buffer'` therefore throws here too, and leaves the folder.

import { Buffer } from 'buffer'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { validatedPath } from './argument-checks.js'
import { doRm } from './core.js'
import { doRmSync, doMkdtempSync } from './core-sync.js'
import { doMkdtemp } from './copy.js'
import { pathText, workingDirectory, type PathLike } from './paths.js'

export interface MkdtempOptions { encoding?: string | null }

/** Node's `getOptions` of a call that takes an encoding: nothing, an encoding, or an object with one, and an encoding Node knows. */
function encodingOption (options: unknown): string | null | undefined {
  if (options === undefined || options === null || typeof options === 'function') return undefined
  const encoding = typeof options === 'string' ? options : typeof options === 'object' ? (options as MkdtempOptions).encoding : undefined
  if (typeof options !== 'string' && typeof options !== 'object') throw invalidArgType('options', 'one of type string or object', options)
  if (typeof encoding === 'string' && encoding !== '' && encoding !== 'buffer' && !Buffer.isEncoding(encoding)) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid encoding. Received '${encoding}'`)
  }
  return encoding
}

export interface DisposableDirectory {
  path: string
  remove: () => void
  [Symbol.dispose]: () => void
}

export interface AsyncDisposableDirectory {
  path: string
  remove: () => Promise<void>
  [Symbol.asyncDispose]: () => Promise<void>
}

/** The path in a Buffer, which Node 24.11.1 cannot resolve: its own error, as it raises it. */
function refuseBuffer (path: Buffer): never {
  throw invalidArgType('paths[1]', 'of type string', path)
}

/** `made` from the root, as Node resolves it while the folder is made: a later `chdir` does not move what `remove` takes. */
const resolved = (made: string): string => made.startsWith('/') ? made : `${workingDirectory()}/${made}`

export function mkdtempDisposableSync (prefix: PathLike, options?: MkdtempOptions | string | null): DisposableDirectory {
  const encoding = encodingOption(options)
  validatedPath(prefix, 'prefix')
  const made = doMkdtempSync(pathText(prefix))
  if (typeof made !== 'string') return refuseBuffer(made)
  if (encoding === 'buffer') refuseBuffer(Buffer.from(made))
  const full = resolved(made)
  const remove = (): void => { doRmSync(full, { recursive: true, force: true }) }
  return { path: made, remove, [Symbol.dispose] () { remove() } }
}

export async function mkdtempDisposable (prefix: PathLike, options?: MkdtempOptions | string | null): Promise<AsyncDisposableDirectory> {
  encodingOption(options)
  validatedPath(prefix, 'prefix')
  const made = await doMkdtemp(prefix, options)
  if (typeof made !== 'string') return refuseBuffer(made)
  const full = resolved(made)
  const remove = async (): Promise<void> => { await doRm(full, { recursive: true, force: true }) }
  return { __proto__: null, path: made, remove, async [Symbol.asyncDispose] () { await remove() } } as AsyncDisposableDirectory
}
