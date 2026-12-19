// fs.promises -- built on fs/core.ts's SAME async core fs/fs.ts's
// callback family uses (code-guidelines.md Rule 3), plus fs.promises.open
// (fs/handle.ts, already built). `constants` mirrors real Node, which
// exposes the identical object at both `fs.constants` and
// `fs.promises.constants`.

import { openHandle } from './handle.js'
import { doOpendir, type Dir, type OpendirOptions } from './dir.js'
import { doCopyFile, doCp, doMkdtemp, type CpOptions } from './copy.js'
import { doChmod } from './permissions.js'
import { doChown } from './ownership.js'
import { doLink } from './hard-links.js'
import { doTruncate } from './truncate.js'
import { doStatfs, type StatfsOptions } from './statfs.js'
import { mkdtempDisposable } from './disposable.js'
import { watchPromise } from './watch.js'
import {
  doAccess, doAppendFile, doMkdir, doReaddir, doReadFile, doReadlink, doRealpath, doRename, doRm, doRmdir, doStat,
  doSymlink, doUnlink, doWriteFile,
  type MkdirOptions, type ReaddirOptions, type ReadFileOptions, type RmdirOptions, type RmOptions, type WriteFileOptions
} from './core.js'
import type { NodeDirent, NodeStats } from './stats.js'
import { FS_CONSTANTS } from './constants.js'
import { encodingOf } from '../encoding.js'
import type { PathLike } from './paths.js'
import { refusingProxy } from '../unimplemented.js'
import { refuseShim } from '../errors.js'
import { Buffer } from 'buffer'


async function readFile (path: PathLike, options?: ReadFileOptions | string): Promise<Uint8Array | string> {
  return await doReadFile(path, encodingOf(options))
}

async function writeFile (path: PathLike, data: unknown, options?: WriteFileOptions | string): Promise<void> {
  await doWriteFile(path, data, options)
}

async function appendFile (path: PathLike, data: unknown, options?: WriteFileOptions | string): Promise<void> {
  await doAppendFile(path, data, options)
}

async function mkdir (path: PathLike, opts?: MkdirOptions): Promise<void> {
  await doMkdir(path, opts)
}

async function readdir (path: PathLike, options: ReaddirOptions & { withFileTypes: true }): Promise<readonly NodeDirent[]>
async function readdir (path: PathLike, options: ReaddirOptions & { encoding: 'buffer' }): Promise<readonly Uint8Array[]>
async function readdir (path: PathLike, options?: ReaddirOptions | string | null): Promise<readonly string[]>
async function readdir (path: PathLike, options?: ReaddirOptions | string | null): Promise<ReadonlyArray<string | Uint8Array | NodeDirent>> {
  return await doReaddir(path, options)
}

async function opendir (path: PathLike, options?: OpendirOptions | string | null): Promise<Dir> {
  return await doOpendir(path, options)
}

async function stat (path: PathLike): Promise<NodeStats> {
  return await doStat(path)
}

async function lstat (path: PathLike): Promise<NodeStats> {
  return await doStat(path, 'lstat')
}

async function rm (path: PathLike, opts?: RmOptions): Promise<void> {
  await doRm(path, opts)
}

async function rename (from: PathLike, to: PathLike): Promise<void> {
  await doRename(from, to)
}

async function unlink (path: PathLike): Promise<void> {
  await doUnlink(path)
}

async function rmdir (path: PathLike, opts?: RmdirOptions): Promise<void> {
  await doRmdir(path, opts)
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

async function copyFile (src: PathLike, dest: PathLike, mode?: number): Promise<void> {
  await doCopyFile(src, dest, mode)
}

async function cp (src: PathLike, dest: PathLike, options?: CpOptions): Promise<void> {
  await doCp(src, dest, options)
}

async function mkdtemp (prefix: PathLike, options?: { encoding?: string | null } | string): Promise<string | Buffer> {
  return await doMkdtemp(prefix, options)
}

/** `mode` is accepted for Node signature parity; doAccess's own header says why it cannot be distinguished. */
async function access (path: PathLike, _mode?: number): Promise<void> {
  await doAccess(path)
}

/** No mode to set (permissions.ts): succeeds after an existence check. */
async function chmod (path: PathLike, mode: unknown): Promise<void> {
  await doChmod(path, mode)
}

/** The arguments are checked and the path must exist; nothing is set (ownership.ts). */
async function chown (path: PathLike, uid: number, gid: number): Promise<void> {
  await doChown(path, uid, gid, 'chown')
}

async function lchown (path: PathLike, uid: number, gid: number): Promise<void> {
  await doChown(path, uid, gid, 'lchown')
}

/** Always `EPERM` once the arguments, the source and the destination are checked (hard-links.ts). */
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

export const promises = refusingProxy({
  access,
  appendFile,
  chmod,
  chown,
  // Data, not a function -- same A169 exception fs/fs.ts's own `known`
  // object documents for the top-level fs.constants.
  constants: FS_CONSTANTS,
  copyFile,
  cp,
  lchmod: chmod,
  lchown,
  link,
  lstat,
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
  watch: watchPromise,
  writeFile
}, otherFsPromisesMember)

// The `fs/promises` module target (module-map.ts) is this file itself: the
// same object as fs.promises, as default export and as named members.
export {
  access,
  appendFile,
  chmod,
  chown,
  copyFile,
  cp,
  chmod as lchmod,
  lchown,
  link,
  lstat,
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
  watchPromise as watch,
  writeFile
}
export const constants = FS_CONSTANTS
export default promises
