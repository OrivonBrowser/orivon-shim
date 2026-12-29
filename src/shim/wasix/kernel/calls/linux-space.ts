// What the file system is and how much room it has (statfs), reserving and zeroing room (fallocate), and renames that
// WASI has no word for (renameat2).

import { E } from '../errno.js'
import { fileRoom } from '../jobs/limits.js'
import { PICKED_MAGIC, isPickedPath } from '../picked/place.js'
import { PICKED_ROOT } from '../../../../shim-electron/picked-paths.js'
import type { Call, OpenFile } from '../types.js'
import { DirectoryFile } from '../vfs/directory.js'
import { fail } from '../vfs/errno.js'
import { RegularFile } from '../vfs/file.js'
import { vfsFor } from '../vfs/index.js'
import { MEMORY_LIMIT, MemoryFile } from '../vfs/memory.js'
import { renamePath } from '../vfs/names.js'
import { renameUnlessThere } from '../vfs/rename-new.js'
import { placeOf } from '../vfs/places.js'
import { Positioned } from '../vfs/positioned.js'
import { offsetOf } from './files-args.js'
import { from, pathAt } from './linux-files.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

/** Linux's magic numbers (`linux/magic.h`). */
const MAGIC = { SYSFS: 0x62656572n, EXT4: 0xef53n, TMPFS: 0x01021994n, PROC: 0x9fa0n, PIPEFS: 0x50495045n, SOCKFS: 0x534f434bn }
const BLOCK = 4096n
/** What is said of the room where the browser tells a page nothing: 1 TiB, which still fits where a program counts KiB in 32 bits. */
const UNKNOWN_BLOCKS = 1n << 28n
const MODE = { KEEP_SIZE: 1, PUNCH_HOLE: 2, ZERO_RANGE: 16 }
const RENAME_NOREPLACE = 1
const RENAME_EXCHANGE = 2

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

interface Space {
  readonly magic: bigint
  readonly blocks: bigint
  readonly free: bigint
}

async function siteSpace (call: Call): Promise<Space> {
  const ask = call.kernel.options.storage ?? (async () => await globalThis.navigator?.storage?.estimate?.())
  const estimate = await ask().catch(() => undefined)
  if (estimate?.quota === undefined) return { magic: MAGIC.EXT4, blocks: UNKNOWN_BLOCKS, free: UNKNOWN_BLOCKS }
  const free = Math.max(0, estimate.quota - (estimate.usage ?? 0))
  return { magic: MAGIC.EXT4, blocks: BigInt(Math.floor(estimate.quota)) / BLOCK, free: BigInt(Math.floor(free)) / BLOCK }
}

/** The mount `path` (absolute, no `..`) lies on. */
async function spaceAt (call: Call, path: string): Promise<Space> {
  if (path === '/proc' || path.startsWith('/proc/')) return { magic: MAGIC.PROC, blocks: 0n, free: 0n }
  if (path === '/sys' || path.startsWith('/sys/')) return { magic: MAGIC.SYSFS, blocks: 0n, free: 0n }
  if (placeOf(path).kind === 'memory' || path === '/dev' || path.startsWith('/dev/')) {
    const blocks = BigInt(MEMORY_LIMIT) / BLOCK
    return { magic: MAGIC.TMPFS, blocks, free: blocks }
  }
  if (path === PICKED_ROOT || path.startsWith(`${PICKED_ROOT}/`)) return { magic: PICKED_MAGIC, blocks: UNKNOWN_BLOCKS, free: UNKNOWN_BLOCKS }
  return await siteSpace(call)
}

async function spaceOf (call: Call, file: OpenFile): Promise<Space> {
  if (file.kind === 'pipe') return { magic: MAGIC.PIPEFS, blocks: 0n, free: 0n }
  if (file.kind === 'socket' || file.kind === 'stream') return { magic: MAGIC.SOCKFS, blocks: 0n, free: 0n }
  if (file instanceof DirectoryFile) return await spaceAt(call, file.base())
  if (file instanceof MemoryFile) return await spaceAt(call, '/dev/shm')
  if (file instanceof RegularFile && file.node.key !== undefined && isPickedPath(file.node.key)) return await spaceAt(call, `/${file.node.key}`)
  return await siteSpace(call)
}

/** `struct statfs` as fifteen 64-bit numbers: type, bsize, blocks, bfree, bavail, files, ffree, fsid, namelen, frsize, flags and four spare. */
function writeStatfs (call: Call, buf: bigint, { magic, blocks, free }: Space): number {
  const figures = [magic, BLOCK, blocks, free, free, blocks, free, 0n, 255n, BLOCK, 0n, 0n, 0n, 0n, 0n]
  const at = pointer(buf)
  call.memory.bytes(at, figures.length * 8)
  figures.forEach((figure, i) => { call.memory.u64(at + i * 8, figure) })
  return 0
}

const statfs: LinuxHandler = async (call, path, buf) => {
  const text = pathAt(call, path)
  const vfs = vfsFor(call.kernel)
  await vfs.stat(call.process.cwd, text, true, call)
  const found = await vfs.resolve(call.process.cwd, text, true, call)
  return writeStatfs(call, buf, await spaceAt(call, found.path))
}

const fstatfs: LinuxHandler = async (call, fd, buf) => writeStatfs(call, buf, await spaceOf(call, call.fds.need(int(fd)).file))

/** Zeros over the bytes of the file between `start` and `end`, up to its end. */
async function zero (file: Positioned, start: number, end: number): Promise<void> {
  const to = Math.min(end, await file.size())
  const zeros = new Uint8Array(Math.min(1 << 20, Math.max(0, to - start)))
  for (let at = start; at < to;) {
    const { written } = await file.overwrite(at, zeros.subarray(0, to - at))
    at += written
  }
}

/** Grows the file to `end`. */
async function extend (file: Positioned, end: number): Promise<void> {
  if (file instanceof RegularFile) await file.grow(end)
  else if (await file.size() < end) await file.setSize(end)
}

/** No space is reserved anywhere: a mode that only reserves does nothing, and those that change bytes change them. */
const fallocate: LinuxHandler = async (call, fdArg, modeArg, offsetArg, lengthArg) => {
  const mode = int(modeArg)
  const offset = BigInt.asIntN(64, offsetArg)
  const length = BigInt.asIntN(64, lengthArg)
  if (offset < 0n || length <= 0n) return -E.INVAL
  const punching = mode === (MODE.PUNCH_HOLE | MODE.KEEP_SIZE)
  if (!punching && (mode & ~(MODE.KEEP_SIZE | MODE.ZERO_RANGE)) !== 0) return -E.NOTSUP
  const file = call.fds.need(int(fdArg)).file
  if (file instanceof DirectoryFile) return -E.BADF
  if (!(file instanceof Positioned)) {
    if (file.kind === 'pipe') return (file.rights.base & 64n) === 0n ? -E.BADF : -E.SPIPE
    return -E.NODEV
  }
  if (!file.writable) return -E.BADF
  const start = offsetOf(offset)
  const end = offsetOf(offset + length)
  // A file made longer past RLIMIT_FSIZE is refused whole: there is no shorter allocation.
  if ((mode & MODE.KEEP_SIZE) === 0 && end > await file.size() && fileRoom(call, 0, end) < end) fileRoom(call, end, 1)
  if (punching || (mode & MODE.ZERO_RANGE) !== 0) await zero(file, start, end)
  if ((mode & MODE.KEEP_SIZE) === 0) await extend(file, end)
  return 0
}

/**
 * Through a third name, undone when a step fails. A program looking between the steps sees one name missing; nothing is
 * ever removed, so neither file can be lost.
 */
async function exchange (call: Call, fromBase: string, source: string, toBase: string, target: string): Promise<void> {
  const vfs = vfsFor(call.kernel)
  const names: string[] = []
  for (const [base, path] of [[fromBase, source], [toBase, target]] as const) {
    await vfs.stat(base, path, false, call)
    // FAT has no exchange of two names, and nothing of the person's is moved through a third.
    const { place, path: resolved } = await vfs.resolve(base, path, false, call)
    names.push(resolved)
    if (place.kind === 'files' && isPickedPath(place.key)) fail('EINVAL')
  }
  // A folder and what is inside it cannot change places.
  const [one, two] = names as [string, string]
  if (one.startsWith(`${two}/`) || two.startsWith(`${one}/`)) fail('EINVAL')
  const aside = `${source.replace(/\/+$/, '')}.exchange-${crypto.randomUUID()}`
  await renamePath(vfs, call, fromBase, source, fromBase, aside)
  try {
    await renamePath(vfs, call, toBase, target, fromBase, source)
  } catch (error) {
    await renamePath(vfs, call, fromBase, aside, fromBase, source)
    throw error
  }
  try {
    await renamePath(vfs, call, fromBase, aside, toBase, target)
  } catch (error) {
    await renamePath(vfs, call, fromBase, source, toBase, target)
    await renamePath(vfs, call, fromBase, aside, fromBase, source)
    throw error
  }
}

const renameat2: LinuxHandler = async (call, oldDir, oldPtr, newDir, newPtr, flagsArg) => {
  const flags = int(flagsArg)
  if (flags !== 0 && flags !== RENAME_NOREPLACE && flags !== RENAME_EXCHANGE) return -E.INVAL
  const source = pathAt(call, oldPtr)
  const target = pathAt(call, newPtr)
  const fromBase = from(call, oldDir, source)
  const toBase = from(call, newDir, target)
  if (flags === 0) await renamePath(vfsFor(call.kernel), call, fromBase, source, toBase, target)
  else if (flags === RENAME_EXCHANGE) await exchange(call, fromBase, source, toBase, target)
  else await renameUnlessThere(vfsFor(call.kernel), call, fromBase, source, toBase, target)
  return 0
}

export const linuxSpace: LinuxCalls = { 43: statfs, 44: fstatfs, 47: fallocate, 276: renameat2 }
