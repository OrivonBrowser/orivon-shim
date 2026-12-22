// fs.promises -- built on fs/core.ts's SAME async core fs/fs.ts's
// callback family uses (code-guidelines.md Rule 3), plus fs.promises.open
// (fs/handle.ts, already built). `constants` mirrors real Node, which
// exposes the identical object at both `fs.constants` and
// `fs.promises.constants`.

import { isCustomIterable, NodeFileHandle, openHandle } from './handle.js'
import { doOpendir, type Dir, type OpendirOptions } from './dir.js'
import { doCopyFile, doMkdtemp } from './copy.js'
import { doCp, type CpOptions } from './cp.js'
import { globIterate, type GlobOptions } from './glob.js'
import { doChmod } from './permissions.js'
import { getOptions, mkdirOptions, parseFileMode } from './arguments.js'
import { doChown } from './ownership.js'
import { doLink } from './hard-links.js'
import { doTruncate } from './truncate.js'
import { doStatfs, type StatfsOptions } from './statfs.js'
import { mkdtempDisposable } from './disposable.js'
import { watchPromise } from './watch.js'
import {
  doAccess, doAppendFile, doMkdir, doReaddir, doReadFile, doReadlink, doRealpath, doRename, doRm, doRmdir, doStat,
  doSymlink, doUnlink, doUtimes,
  type MkdirOptions, type ReaddirOptions, type ReadFileOptions, type RmdirOptions, type RmOptions, type WriteFileOptions
} from './core.js'
import { readdirRecursivePromise, wantsRecursive } from './readdir-recursive.js'
import { statsFor, wantsBigInt, type NodeBigIntStats, type NodeDirent, type NodeStats, type StatOptions } from './stats.js'
import { FS_CONSTANTS } from './constants.js'
import { prepareWriteFile, writeFilePrepared } from './write-file.js'
import { encodingOf } from '../encoding.js'
import { pathText, type PathLike } from './paths.js'
import { checkedTimes } from './timestamp.js'
import { REFUSED_NAMES } from '../refused-names.generated.js'
import { refusingProxy } from '../unimplemented.js'
import { refuseShim } from '../errors.js'
import { Buffer } from 'buffer'
import { pinNames } from '../pin-names.js'


async function readFile (path: PathLike | NodeFileHandle, options?: ReadFileOptions | string | null): Promise<Uint8Array | string> {
  const given = getOptions(options, { flag: 'r' } as ReadFileOptions) as ReadFileOptions
  if (!(path instanceof NodeFileHandle)) pathText(path)
  // A `FileHandle` is read from where it stands, and an empty flag is `r`, as Node's promise form reads them.
  return await doReadFile(path, given.encoding, { flag: given.flag === '' ? 'r' : given.flag, signal: given.signal })
}

async function writeFile (path: PathLike | NodeFileHandle, data: unknown, options?: WriteFileOptions | string): Promise<void> {
  await writeFilePrepared(path, data, prepareWriteFile(path, data, options, true))
}

async function appendFile (path: PathLike | NodeFileHandle, data: unknown, options?: WriteFileOptions | string | null): Promise<void> {
  if (!(path instanceof NodeFileHandle)) pathText(path)
  // Node's promise form is `writeFile` with the flag `a`, which takes an iterable of pieces, undocumented here.
  if (isCustomIterable(data)) return await appendPieces(path, data, options)
  await doAppendFile(path, data, options)
}

async function appendPieces (path: PathLike | NodeFileHandle, data: unknown, options?: WriteFileOptions | string | null): Promise<void> {
  const given = getOptions(options, { encoding: 'utf8', mode: 0o666, flag: 'a' } as WriteFileOptions) as WriteFileOptions
  if (path instanceof NodeFileHandle) return await path.writeFile(data, given)
  const handle = await openHandle(path, given.flag === undefined || given.flag === '' ? 'a' : given.flag, parseFileMode(given.mode, 'mode', 0o666))
  try {
    await handle.writeFile(data, given)
    if (given.flush === true) await handle.sync()
  } finally {
    await handle.close()
  }
}

async function mkdir (path: PathLike, options?: MkdirOptions | number | string | null): Promise<string | undefined> {
  const { recursive, mode } = mkdirOptions(options, true)
  pathText(path)
  const first = await doMkdir(path, { recursive, mode })
  return recursive ? first : undefined
}

async function readdir (path: PathLike, options: ReaddirOptions & { withFileTypes: true }): Promise<readonly NodeDirent[]>
async function readdir (path: PathLike, options: ReaddirOptions & { encoding: 'buffer' }): Promise<readonly Uint8Array[]>
async function readdir (path: PathLike, options?: ReaddirOptions | string | null): Promise<readonly string[]>
async function readdir (path: PathLike, options?: ReaddirOptions | string | null): Promise<ReadonlyArray<string | Uint8Array | NodeDirent>> {
  if (wantsRecursive(options, false)) return await readdirRecursivePromise(path, options)
  return await doReaddir(path, options)
}

async function opendir (path: PathLike, options?: OpendirOptions | string | null): Promise<Dir> {
  return await doOpendir(path, options)
}

async function stat (path: PathLike, options: StatOptions & { bigint: true }): Promise<NodeBigIntStats>
async function stat (path: PathLike, options?: StatOptions): Promise<NodeStats>
async function stat (path: PathLike, options?: StatOptions): Promise<NodeStats | NodeBigIntStats> {
  const bigint = wantsBigInt(options)
  return statsFor(await doStat(path), bigint)
}

async function lstat (path: PathLike, options: StatOptions & { bigint: true }): Promise<NodeBigIntStats>
async function lstat (path: PathLike, options?: StatOptions): Promise<NodeStats>
async function lstat (path: PathLike, options?: StatOptions): Promise<NodeStats | NodeBigIntStats> {
  const bigint = wantsBigInt(options)
  return statsFor(await doStat(path, 'lstat'), bigint)
}

async function utimes (path: PathLike, atime: unknown, mtime: unknown): Promise<void> {
  const times = checkedTimes(path, atime, mtime)
  await doUtimes(path, times.atime, times.mtime, 'utime')
}

async function lutimes (path: PathLike, atime: unknown, mtime: unknown): Promise<void> {
  const times = checkedTimes(path, atime, mtime)
  await doUtimes(path, times.atime, times.mtime, 'lutime')
}

async function rm (path: PathLike, opts?: RmOptions): Promise<void> {
  pathText(path)
  await doRm(path, opts)
}

async function rename (from: PathLike, to: PathLike): Promise<void> {
  await doRename(from, to)
}

async function unlink (path: PathLike): Promise<void> {
  await doUnlink(path)
}

async function rmdir (path: PathLike, opts?: RmdirOptions): Promise<void> {
  pathText(path)
  await doRmdir(path, opts, true)
}

/** `encoding: 'buffer'` returns the path as a Buffer, same shorthand fs/fs.ts's callback/sync realpath share. */
async function realpath (path: PathLike, options?: { encoding?: string | null } | string | null): Promise<string | Buffer> {
  const result = await doRealpath(path)
  return encodingOf(options) === 'buffer' ? Buffer.from(result) : result
}

/** The target of a link the shim keeps (links.ts), in `encoding` (`'buffer'` for a Buffer). */
async function readlink (path: PathLike, options?: { encoding?: string | null } | string | null): Promise<string | Buffer> {
  return await doReadlink(path, options)
}

/** `type` is accepted and changes nothing, since a link here leads to a file or a folder alike. */
async function symlink (target: PathLike, path: PathLike, _type?: string | null): Promise<void> {
  await doSymlink(target, path)
}

async function copyFile (src: PathLike, dest: PathLike, mode?: number | null): Promise<void> {
  await doCopyFile(src, dest, mode)
}

async function cp (src: PathLike, dest: PathLike, options?: CpOptions): Promise<void> {
  await doCp(src, dest, options)
}

async function mkdtemp (prefix: PathLike, options?: { encoding?: string | null } | string | null): Promise<string | Buffer> {
  return await doMkdtemp(prefix, options)
}

/** The matches as an async iterator (glob.ts): a bad argument is the first `next()`'s rejection, as Node's. */
async function * glob (pattern: string | readonly string[], options?: GlobOptions): AsyncGenerator<string | NodeDirent> {
  yield * globIterate(pattern, options)
}

/** `mode` is read only for the system's programs (system-bin.ts); doAccess's own header says why elsewhere it is not. */
async function access (path: PathLike, mode?: number): Promise<void> {
  await doAccess(path, 'access', mode)
}

/** No mode to set (permissions.ts): succeeds after an existence check. */
async function chmod (path: PathLike, mode: unknown): Promise<void> {
  await doChmod(path, mode)
}

/** Nothing is set either (permissions.ts); a function of its own, so it carries its own name. */
async function lchmod (path: PathLike, mode: unknown): Promise<void> {
  await doChmod(path, mode)
}

/** The arguments are checked and the path must exist; nothing is set (ownership.ts). */
async function chown (path: PathLike, uid: number, gid: number): Promise<void> {
  await doChown(path, uid, gid, 'chown')
}

async function lchown (path: PathLike, uid: number, gid: number): Promise<void> {
  await doChown(path, uid, gid, 'lchown')
}

/** A second name for a file (hard-links.ts). */
async function link (existingPath: PathLike, newPath: PathLike): Promise<void> {
  await doLink(existingPath, newPath)
}

async function truncate (path: PathLike, length: number | null = 0): Promise<void> {
  await doTruncate(path, length)
}

async function statfs (path: PathLike, options?: StatfsOptions): ReturnType<typeof doStatfs> {
  return await doStatfs(path, options)
}

function otherFsPromisesMember (prop: string) {
  return refuseShim(
    `fs.promises.${prop}`, 'unimplemented',
    `fs.promises.${prop} is real Node fs surface this shim has not implemented and has not ` +
    'decided whether it will. See docs/planning/compatibility-matrix.md Table 3.'
  )
}

const promises = refusingProxy({
  access,
  appendFile,
  chmod,
  chown,
  // Data, not a function -- same A169 exception fs/fs.ts's own `known`
  // object documents for the top-level fs.constants.
  constants: FS_CONSTANTS,
  copyFile,
  cp,
  glob,
  lchmod,
  lchown,
  link,
  lstat,
  lutimes,
  mkdir,
  mkdtemp,
  mkdtempDisposable,
  open: openHandle,
  opendir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  statfs,
  symlink,
  truncate,
  unlink,
  utimes,
  watch: watchPromise,
  writeFile
}, otherFsPromisesMember, REFUSED_NAMES['fs/promises'] ?? [])

// The `fs/promises` module target (module-map.ts) is this file itself: the
// same object as fs.promises, as default export and as named members.
export {
  access,
  appendFile,
  chmod,
  chown,
  copyFile,
  cp,
  glob,
  lchmod,
  lchown,
  link,
  lstat,
  lutimes,
  mkdir,
  mkdtemp,
  mkdtempDisposable,
  openHandle as open,
  opendir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  statfs,
  symlink,
  truncate,
  unlink,
  utimes,
  watchPromise as watch,
  writeFile
}
export const constants = FS_CONSTANTS
// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(promises, {
  access: 'access',
  appendFile: 'appendFile',
  chmod: 'chmod',
  chown: 'chown',
  copyFile: 'copyFile',
  cp: 'cp',
  glob: 'glob',
  lchmod: 'lchmod',
  lchown: 'lchown',
  link: 'link',
  lstat: 'lstat',
  lutimes: 'lutimes',
  mkdir: 'mkdir',
  mkdtemp: 'mkdtemp',
  mkdtempDisposable: 'mkdtempDisposable',
  open: 'open',
  opendir: 'opendir',
  readFile: 'readFile',
  readdir: 'readdir',
  readlink: 'readlink',
  realpath: 'realpath',
  rename: 'rename',
  rm: 'rm',
  rmdir: 'rmdir',
  stat: 'stat',
  statfs: 'statfs',
  symlink: 'symlink',
  truncate: 'truncate',
  unlink: 'unlink',
  utimes: 'utimes',
  watch: '_watch',
  writeFile: 'writeFile'
})
