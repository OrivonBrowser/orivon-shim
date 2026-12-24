// statfs, statfsSync and fs.promises.statfs. orivon.fs reports no figures for the space under the app's files, and
// the browser's own storage estimate is asynchronous and measures a different place, so the answer is a fixed one, as
// `os.freemem` answers a fixed number: a program that checks for room before it writes finds plenty. The path must
// exist, and `bigint: true` answers every figure as a `bigint`, as Node does.

import { callbackArgument, validatedPath } from './argument-checks.js'
import { doAccess } from './core.js'
import { confineSync, fsError, pathText, type PathLike } from './paths.js'
import type { NodeCallback } from './handle.js'
import { fromEventLoop } from '../uncaught.js'

export interface StatfsOptions { bigint?: boolean }

/** The one block size of the fixed answer: 4096 bytes, as most volumes have. */
const BLOCK_SIZE = 4096
/** Blocks (and so free blocks and files): 2^30 of 4096 bytes is 4 TiB, more than any app's files will fill. */
const BLOCKS = 2 ** 30

type Figure = number | bigint

/** Node's `StatFs`: the figures of a volume, as numbers or, with `bigint: true`, as `bigint`s. */
export class StatFs<T extends Figure = number> {
  type: T
  bsize: T
  frsize: T
  blocks: T
  bfree: T
  bavail: T
  files: T
  ffree: T

  constructor (figure: (value: number) => T) {
    this.type = figure(0)
    this.bsize = figure(BLOCK_SIZE)
    this.frsize = figure(BLOCK_SIZE)
    this.blocks = figure(BLOCKS)
    this.bfree = figure(BLOCKS)
    this.bavail = figure(BLOCKS)
    this.files = figure(BLOCKS)
    this.ffree = figure(BLOCKS)
  }
}

/** The answer for `options`: Node reads `options.bigint` (so a `null` options object throws as it does) and takes only `true` for `bigint`. */
function answer (options: StatfsOptions | undefined): StatFs<number> | StatFs<bigint> {
  const bigint = (options === undefined ? false : options.bigint) === true
  return bigint ? new StatFs((value) => BigInt(value)) : new StatFs((value) => value)
}

export async function doStatfs (path: PathLike, options?: StatfsOptions): Promise<StatFs<number> | StatFs<bigint>> {
  validatedPath(path)
  const result = answer(options)
  await doAccess(path, 'statfs')
  return result
}

/** `fs.statfs(path[, options], callback)`: the callback is checked first, then the path. */
export function statfs (path: PathLike, callback: NodeCallback<StatFs<number>>): void
export function statfs (path: PathLike, options: StatfsOptions & { bigint: true }, callback: NodeCallback<StatFs<bigint>>): void
export function statfs (path: PathLike, options: StatfsOptions, callback: NodeCallback<StatFs<number> | StatFs<bigint>>): void
export function statfs (path: PathLike, ...args: readonly unknown[]): void {
  const [options, callback] = typeof args[0] === 'function' ? [undefined, args[0]] : [args[0] === undefined ? { bigint: false } : args[0] as StatfsOptions, args[1]]
  const done = callbackArgument<NodeCallback<StatFs<number> | StatFs<bigint>>>(callback)
  validatedPath(path)
  answer(options)
  doStatfs(path, options).then(
    (result) => { fromEventLoop(() => { done(null, result) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/**
 * `exists` is the caller's existence check (fs.existsSync, which works on a page too, and which a module cannot import
 * from here). A path outside the app's files, or a picked one, fails before it, as it does for every synchronous call.
 */
export function statfsSyncWith (exists: (path: PathLike) => boolean, path: PathLike, options?: StatfsOptions): StatFs<number> | StatFs<bigint> {
  validatedPath(path)
  const result = answer(options)
  confineSync(path, 'statfs', 'fs.statfsSync')
  if (!exists(path)) throw fsError('ENOENT', 'no such file or directory', 'statfs', pathText(path))
  return result
}
