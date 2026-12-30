// The async core fs/fs.ts's callback family and fs/promises.ts's
// `fs.promises` both call -- one implementation per operation, never two
// (code-guidelines.md Rule 3), so encoding, error-mapping and the
// append-vs-write choice cannot drift between the two surfaces the way they
// would if each re-implemented its own copy over `appFs().*`.
//
// EVERY EXPORTED do*() FUNCTION HERE THROWS AN ALREADY NODE-SHAPED ERROR,
// EXACTLY ONCE -- never a raw OrivonError. A caller (callback wrapper or
// promise export) must never wrap the rejection through toNodeError a
// second time: doAppendFile's error already passed through it once, inside
// fs/handle.ts's own `guarded()`, and re-mapping an error whose `.code`
// is already a platform errno (not one of OrivonErrorCode's closed values)
// would silently overwrite it with toNodeError's 'internal' fallback.
//
// PATHS ARE MAPPED IN ONE PLACE, fs/paths.ts's `confine`: the links of the app's files are followed (fs/links.ts),
// the virtual root is stripped from an absolute path, a relative one reaches orivon.fs
// exactly as written, and one outside the root fails EACCES before any call. The calls that act on a link itself
// (`lstat`, `readlink`, `symlink`, `unlink`, `rm`, `rmdir`, `rename`) ask `confine` to leave the last component alone.
// The root itself never reaches orivon.fs (fs/root.ts). A stand-in path for a file or folder the person
// picked (shim-electron/picked-paths.ts) is answered first, by the pick's own handle (fs/picked.ts), and
// never reaches orivon.fs either.

import '../child-signals-install.js'
import { helperMayBeWaitedFor, largeSeen, PAGE_CAP } from './sync-agent.js'
import { direntNamed, direntOf, toNodeStats, type NodeDirent, type NodeStats } from './stats.js'
import { descriptorPath } from './std-descriptors.js'
import { checkTimes, diskTimes, dropTimesUnder, keepTimes, moveTimes, onDisk } from './times.js'
import { creationMode, keepNewMode, permits, usualMode } from './modes.js'
import { flushRecords, loadRecord, loadRecords, loadRecordsToMove, recordOf, setRecord } from './records.js'
import { clearProbes, touch, touches } from './touch.js'
import { dataKeyOf } from './store-keys.js'
import { followRemoval, followRename } from './open-paths.js'
import { isKeptLink } from './open-links.js'
import { toFsError } from './errors.js'
import { onWindows } from './host-system.js'
import { renameWithOpenFiles } from './open-moves.js'
import { pageHooks, twinRenames } from './page-hooks.js'
import type { DirectoryEntry, FileStat } from '../../contracts/handles.js'
import { systemEntry } from '../system-programs.js'
import { asyncHandleOf, NodeFileHandle, openHandle } from './handle.js'
import { announce, announceRenamedTo, announceWrite, watchersExist } from './notices.js'
import { markRoot } from './root-index.js'
import { listRoot, listRootDisk } from './root-list.js'
import { diskRmdir, diskUtimes, listKinds, throughFile, listPickedKinds, removePickedFolder, type Listed } from './disk-entries.js'
import {
  assertRootMkdirAllowed, isRootPath, rootIsDirectoryError, rootNotRemovableError, rootStat
} from './root.js'
import { asReadlinkError, confine, fsError, guarded, notALinkError, pathText, throughNewLinks, toConfinedPath, type FsCall, nameUsed, type PathLike, isThere } from './paths.js'
import { progress } from './progress.js'
import { ancestorOf, ancestorStat, assertAncestorMkdirAllowed } from './ancestors.js'
import { createListing } from './entry-kinds.js'
import { nameIn } from './entry-name.js'
import { kindOf, rememberStat } from './kind-cache.js'
import { entryAt, forgetMissing, isEmptyFile, isShared, keyOf, linkAt, linkTargetOf, refresh, touchesLinks, tableVersion, tooLong } from './links.js'
import { didPlainly } from './link-changes.js'
import { changeFor, removeOne, removeTree, renameOne, ROUNDS, writeByPath } from './names.js'
import { isSocketEntry, isMark } from './socket-entries.js'
import { decode, encode, encodingOf } from '../encoding.js'
import { toBytesJoined } from '../stream-bytes.js'
import { outOfRangeError } from '../arg-errors.js'
import {
  abortError, flagReads, getOptions, invalidType, parseFileMode, removalOptions, unknownEncoding, validateBoolean,
  warnedOnce, type RemovalOptions
} from './arguments.js'
import { openRequest } from './flags.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { Buffer } from 'buffer'
import { dirname, join } from 'path/posix'
import {
  pickedMkdir, pickedReaddir, pickedReadFile, pickedRename, pickedRm, pickedRmdir, pickedStat, pickedTarget, pickedWriteFile, READ_CHUNK
} from './picked.js'
import { systemAccess, systemBytes, systemFound, systemListing, systemMkdir, systemRealpath } from './system-bin.js'
import { appFs } from './disk-names.js'

export interface ReadFileOptions { encoding?: string | null, flag?: string | number, signal?: AbortSignal }
export interface WriteFileOptions { encoding?: string | null, flag?: string | number, mode?: string | number, signal?: AbortSignal, flush?: boolean }
export interface MkdirOptions { recursive?: boolean, mode?: string | number }
export interface RmOptions { recursive?: boolean, force?: boolean, maxRetries?: number, retryDelay?: number }
export interface RmdirOptions { recursive?: boolean, maxRetries?: number, retryDelay?: number }
export interface ReaddirOptions { encoding?: string | null, withFileTypes?: boolean, recursive?: boolean }

/** What a file read honours beside the encoding: the open flag (and the name Node calls it by in its errors) and the signal. */
export interface ReadFileExtras { readonly flag?: unknown, readonly signal?: AbortSignal | undefined }

/** The bytes as the text or `Buffer` the encoding asks for; `buffer` is no encoding Node's read knows, and it is refused as it refuses it. */
export function decodeFile (bytes: Uint8Array, encoding: string | null | undefined): Uint8Array | string {
  if (encoding === 'buffer') throw unknownEncoding(encoding)
  return decode(bytes, encoding)
}

/**
 * Reads `handle` to the end, a megabyte at a time, looking at the signal before each piece: from where the handle stands, or
 * with `fromStart` from the first byte at explicit positions (a file the call opened itself, whose append flag starts the
 * handle's position at the end).
 */
async function readToEnd (handle: NodeFileHandle, signal: AbortSignal | undefined, fromStart = false): Promise<Uint8Array> {
  const chunk = new Uint8Array(READ_CHUNK)
  const parts: Uint8Array[] = []
  let position = 0
  for (;;) {
    if (signal?.aborted === true) throw abortError(signal)
    const { bytesRead } = await handle.read(chunk, 0, READ_CHUNK, fromStart ? position : null)
    if (bytesRead === 0) break
    parts.push(chunk.slice(0, bytesRead))
    position += bytesRead
  }
  return toBytesJoined(parts)
}

/** Fails the call `AbortError` when the signal has aborted by now: a call, so a look made before an `await` is not taken for the answer after it. */
function throwIfAborted (signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal)
}

/** The open handle a descriptor or a `FileHandle` stands for. A closed `FileHandle` has the descriptor -1, which Node's check of one reports. */
export function openedHandle (target: number | NodeFileHandle, syscall: string): NodeFileHandle {
  const handle = asyncHandleOf(typeof target === 'number' ? target : target.fd, syscall)
  if (!(handle instanceof Error)) return handle
  if (typeof target !== 'number') throw outOfRangeError('fd', '>= 0 && <= 2147483647', -1)
  throw handle
}

export function assertNoSocket (bytes: Uint8Array, path: PathLike): void {
  if (isMark(bytes)) throw fsError('ENXIO', 'no such device or address', 'open', pathText(path))
}

/**
 * `readFile`: one `readFile` call of the broker for the plain flag `r`. Any other flag opens the file with it, as
 * Node does (a write-only flag has made or emptied the file by the time the read fails `EBADF`), and a descriptor or a
 * `FileHandle` is read from where it stands to the end, the descriptor left open. A file the call opens is read whole
 * from its first byte, an append flag included. The signal is looked at before anything is asked, before each piece and
 * once the read of the plain flag has answered, and fails the call `AbortError`.
 */
export async function doReadFile (path: PathLike | number | NodeFileHandle, encoding: string | null | undefined, extras: ReadFileExtras = {}): Promise<Uint8Array | string> {
  const { signal } = extras
  path = descriptorPath(path) ?? path
  if (typeof path === 'number' || path instanceof NodeFileHandle) {
    if (signal?.aborted === true) throw abortError(signal)
    const read = await readToEnd(openedHandle(path, 'read'), signal)
    if (read.length > PAGE_CAP) await largeSeen()
    return decodeFile(read, encoding)
  }
  if (signal?.aborted === true) throw abortError(signal)
  const request = openRequest(extras.flag as string | number | null | undefined)
  const plain = request.flags === 'r' && !request.synchronous && !request.directory && request.noFollow !== true
  if (!plain) {
    const handle = await openHandle(path, extras.flag as string | number | null | undefined)
    try {
      if (!flagReads(typeof extras.flag === 'number' ? extras.flag : request.flags)) throw fsError('EBADF', 'bad file descriptor', 'read')
      return decodeFile(await readToEnd(handle, signal, true), encoding)
    } finally {
      await handle.close().catch(() => {})
    }
  }
  const installed = systemBytes(path)
  if (installed !== undefined) return decodeFile(installed, encoding)
  const picked = pickedTarget(path, 'open')
  if (picked !== undefined) {
    const bytes = await pickedReadFile(picked)
    throwIfAborted(signal)
    return decodeFile(bytes, encoding)
  }
  const confined = await confine(path, 'open')
  if (isRootPath(confined)) rootIsDirectoryError('read')
  const { value: bytes } = await throughNewLinks(path, 'open', confined,
    async (at) => await guarded(async () => await appFs().readFile(at), { syscall: 'open', path }), (read) => read.length === 0)
  if (bytes.length > PAGE_CAP) await largeSeen()
  throwIfAborted(signal)
  assertNoSocket(bytes, path)
  return decodeFile(bytes, encoding)
}

/** Node's writeFile flag: 'w' (the default) is one whole-file write; any other flag opens the file with it, so 'a' appends and 'wx' is an exclusive create. */
export async function doWriteFile (path: PathLike, data: unknown, options: WriteFileOptions | string | null | undefined): Promise<void> {
  const bytes = encode(data, encodingOf(options))
  const flag = typeof options === 'object' && options !== null ? options.flag : undefined
  const mode = typeof options === 'object' && options !== null ? options.mode : undefined
  // An empty or null flag is `w`, as Node's `options.flag || 'w'`.
  if (flag && flag !== 'w') { await writeThroughHandle(path, bytes, flag, mode); return }
  const picked = pickedTarget(path, 'open')
  if (picked !== undefined) { await pickedWriteFile(picked, bytes); return }
  const confined = await confine(path, 'open')
  if (isRootPath(confined)) rootIsDirectoryError('open')
  const kept = creationMode(mode, false)
  const made = kept !== undefined && !await isThere(confined, path)
  const existed = kept === undefined ? await existedBefore(confined) : !made
  await assertParentFolder(confined, path)
  const call = { syscall: 'open', path }
  await writeByPath(path, confined, bytes, call, async (at) => { await guarded(async () => { await appFs().writeFile(at, bytes) }, call) })
  if (made) { keepNewMode(confined, kept, await madeAs(confined, kept, false)); await flushRecords() }
  if (bytes.length > PAGE_CAP) await largeSeen()
  announceWrite(confined, existed, nameUsed(path, confined))
}

/** The host's whole-file write makes the folders above a file, where Node fails `ENOENT`: a nested path's folder is asked for first. */
async function assertParentFolder (confined: string, path: PathLike): Promise<void> {
  const folder = dirname(confined)
  if (folder === '.' || folder === '/' || isRootPath(folder)) return
  const stat = await guarded(async () => await appFs().stat(folder), { syscall: 'open', path })
  if (!stat.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'open', pathText(path))
}

/** Whether `confined` exists, asked only while something watches (notices.ts): a creating write announces 'rename' first. Unknown reads as existing. */
export async function existedBefore (confined: string): Promise<boolean> {
  if (!watchersExist()) return true
  return await isThere(confined, confined)
}

/** An `appendFile` call after Node's checks of what it was given: the bytes, the flag, the mode, the signal, and whether to sync. */
export interface AppendRequest {
  readonly bytes: Uint8Array
  readonly flag: string | number
  readonly mode: number
  readonly signal: AbortSignal | undefined
  readonly flush: boolean
}

/** What Node's `writeAll` writes at a time when it looks at a signal between the pieces. */
const WRITE_PIECE = 512 * 1024

/**
 * Node's checks of `appendFile(path, data, options)`, which it makes before it touches a file and throws from the call
 * itself in the callback form: the options, `flush`, the type of the data and its encoding, then (for a path, once the
 * signal has not already aborted) the path's type and the mode. A descriptor or a `FileHandle` takes no mode and no flag.
 */
export function prepareAppend (path: PathLike | number | NodeFileHandle, data: unknown, options: unknown): AppendRequest {
  const given = getOptions(options, { encoding: 'utf8', mode: 0o666, flag: 'a' } as WriteFileOptions) as WriteFileOptions
  const flush = given.flush ?? false
  validateBoolean(flush, 'options.flush')
  if (typeof data !== 'string' && !ArrayBuffer.isView(data)) throw invalidType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
  if (typeof data === 'string' && given.encoding === 'buffer') throw unknownEncoding(given.encoding)
  const bytes = encode(data, given.encoding ?? 'utf8')
  const flag = typeof path === 'number' || path instanceof NodeFileHandle || !given.flag ? 'a' : given.flag
  const signal = given.signal
  const aborted = signal?.aborted === true
  if (!aborted && typeof path !== 'number' && !(path instanceof NodeFileHandle)) pathText(path)
  const mode = aborted || typeof path === 'number' || path instanceof NodeFileHandle ? 0o666 : parseFileMode(given.mode, 'mode', 0o666)
  return { bytes, flag, mode, signal, flush }
}

/**
 * Writes `bytes` at the handle's position, in pieces with a look at the signal before each when there is one. A write
 * may take less than it was given, so the rest is written after it.
 */
async function writeAllTo (handle: NodeFileHandle, bytes: Uint8Array, signal: AbortSignal | undefined): Promise<void> {
  const piece = signal === undefined ? bytes.length : WRITE_PIECE
  let offset = 0
  do {
    if (signal?.aborted === true) throw abortError(signal)
    const { bytesWritten } = await handle.write(bytes, offset, Math.min(piece, bytes.length - offset))
    offset += progress(bytesWritten, bytes.length - offset)
  } while (offset < bytes.length)
}

/**
 * `appendFile` after `prepareAppend`: the bytes go in at the position of a descriptor or a `FileHandle`, and at the
 * end of a file the flag `a` opens (any other flag as Node's `appendFile` takes it); an aborted signal fails the call
 * before a file is opened and between pieces, and a file opened for it is closed.
 */
export async function appendPrepared (path: PathLike | number | NodeFileHandle, request: AppendRequest): Promise<void> {
  if (request.signal?.aborted === true) throw abortError(request.signal)
  if (typeof path === 'number' || path instanceof NodeFileHandle) {
    // A handle that is closed reads as descriptor -1, which Node's write refuses `EBADF`.
    if (typeof path !== 'number' && path.fd === -1) throw fsError('EBADF', 'bad file descriptor', 'write')
    const handle = openedHandle(path, 'write')
    await writeAllTo(handle, request.bytes, request.signal)
    if (request.flush) await handle.sync()
    return
  }
  const handle = await openHandle(path, request.flag, request.mode)
  try {
    await writeAllTo(handle, request.bytes, request.signal)
    if (request.flush) await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
  await closeAppended(handle)
}

/** Closes the file a call by path opened to write to its end, and remembers the path was appended to (link-changes.ts). */
async function closeAppended (handle: NodeFileHandle): Promise<void> {
  const file = NodeFileHandle.fileOf(handle)
  await handle.close()
  if (file.flags.startsWith('a')) didPlainly(keyOf(file.path), 'appended')
}

/** `appendFile` for a caller with nothing to throw before it is a promise: the checks and the write. */
export async function doAppendFile (path: PathLike | number | NodeFileHandle, data: unknown, options: unknown): Promise<void> {
  await appendPrepared(path, prepareAppend(path, data, options))
}

/**
 * One open plus one cursor-relative write -- never read-modify-write.
 * fs/handle.ts's `initialCursor` seeds the cursor at the file's current
 * size for an append flag and at 0 otherwise, so the write lands at EOF for
 * 'a' with no extra read and no quota charge for bytes it never touches. On a
 * write failure the handle is still closed (best effort, swallowing a close
 * error so it cannot hide the real one) before the original error propagates.
 */
async function writeThroughHandle (path: PathLike, bytes: Uint8Array, flags: string | number, mode?: unknown): Promise<void> {
  const handle = await openHandle(path, flags, mode)
  try {
    await writeAllTo(handle, bytes, undefined)
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
  await closeAppended(handle)
}

/** The spelling of the path one level up as Node's `mkdir -p` cuts it: at the last separator, or `undefined` when there is none. */
export function cutAtSeparator (text: string): string | undefined {
  const index = text.lastIndexOf('/')
  return index < 0 ? undefined : text.slice(0, index)
}

/**
 * The folder `mkdir` with `recursive` makes first, as Node answers it: the shortest of the path's own spellings, each cut at its
 * last separator, that does not exist yet, kept as the app wrote it (relative or absolute, a `..` where it wrote one). `undefined`
 * when the whole path exists. `exists` answers for one spelling and is asked from the full path upward, until it says yes.
 */
export async function firstFolderMade (text: string, exists: (spelling: string) => Promise<boolean>): Promise<string | undefined> {
  let missing: string | undefined
  for (let spelling: string | undefined = text; spelling !== undefined; spelling = cutAtSeparator(spelling)) {
    if (spelling === '' || await exists(spelling)) break
    missing = spelling
  }
  return missing
}

/**
 * `mkdir`: the folder it made first when `recursive` made any (`undefined` for a path that existed, and without `recursive`),
 * as Node answers. The mode is checked by the caller (arguments.ts) and kept nowhere: the confined fs has no mode to keep. `call`
 * names the syscall and path of Node's errors when another call (`mkdtemp`) makes the folder. `mkdir -p` of the root succeeds
 * locally (@seald-io/nedb's own `path.dirname('settings.db')` is '.'); fs/root.ts says why.
 */
export async function doMkdir (path: PathLike, opts: MkdirOptions | undefined, call: FsCall = { syscall: 'mkdir', path }): Promise<string | undefined> {
  const recursive = opts?.recursive === true
  if (systemMkdir(path, opts)) return undefined
  const picked = pickedTarget(path, 'mkdir')
  if (picked !== undefined) {
    const first = recursive
      ? await firstFolderMade(picked.text, async (spelling) => {
        const at = pickedTarget(spelling, 'mkdir')
        return at === undefined || await at.ops.stat(at.rel).then(() => true, () => false)
      })
      : undefined
    await pickedMkdir(picked, opts)
    return first
  }
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) { assertAncestorMkdirAllowed(ancestor, opts); return undefined }
  const confined = await confine(path, 'mkdir')
  if (isRootPath(confined)) { assertRootMkdirAllowed(opts); return undefined }
  // A link at the name is something there, even one that leads nowhere.
  if (!recursive && await isKeptLink(path, 'mkdir')) throw fsError('EEXIST', 'file already exists', call.syscall, pathText(path))
  const first = recursive ? await firstFolderMade(pathText(path), async (spelling) => await folderOrFileExists(spelling)) : undefined
  await guarded(async () => { await appFs().mkdir(confined, recursive ? { recursive: true } : undefined) }, call)
  if (!recursive || first !== undefined) {
    await keepFolderModes(opts?.mode, confined, recursive ? await confine(first as string, 'mkdir') : confined)
    announce(confined, 'rename')
  }
  return first
}

/** The stat of what was just made, asked only where the mode to keep reads the same without a record. */
async function madeAs (path: string, mode: number, directory: boolean): Promise<FileStat | undefined> {
  if (mode !== usualMode(directory)) return undefined
  return await guarded(async () => await appFs().stat(path)).catch(() => undefined)
}

/** `mkdir`'s mode, kept for every folder the call made: `made` and those it lies in up to `first`. */
async function keepFolderModes (mode: unknown, made: string, first: string): Promise<void> {
  const kept = creationMode(mode, true)
  if (kept === undefined) return
  const disk = await madeAs(made, kept, true)
  for (let folder = made; ; folder = dirname(folder)) {
    keepNewMode(folder, kept, disk, true)
    if (folder === first || folder === dirname(folder) || folder === '.') break
  }
  await flushRecords()
}

/** Whether `spelling`, one cut of a path being made, is there: the directories above the app's files and the root always are. Any answer but a plain "not found" counts as there, so a probe never decides a failure of its own. */
async function folderOrFileExists (spelling: string): Promise<boolean> {
  if (ancestorOf(spelling) !== undefined) return true
  try {
    const confined = await confine(spelling, 'mkdir')
    if (isRootPath(confined)) return true
    await guarded(async () => { await appFs().stat(confined) }, { syscall: 'mkdir', path: spelling })
    return true
  } catch (error) {
    return (error as { code?: string }).code !== 'ENOENT'
  }
}

/**
 * `readdir`'s listing, and `opendir`'s: `syscall` is the call Node names in the errors of the one that asked (`scandir`
 * for `readdir`, `opendir`), so a missing path and a file read as Node's for either. The root is listed from the shim's index of it (root-list.ts).
 */
export async function doReaddir (path: PathLike, options: ReaddirOptions & { withFileTypes: true }, syscall?: string): Promise<readonly NodeDirent[]>
export async function doReaddir (path: PathLike, options: ReaddirOptions | string | null | undefined, syscall?: string): Promise<ReadonlyArray<string | Uint8Array | NodeDirent>>
export async function doReaddir (path: PathLike, options: ReaddirOptions | string | null | undefined, syscall = 'scandir'): Promise<ReadonlyArray<string | Uint8Array | NodeDirent>> {
  const installed = systemListing(path, options, syscall)
  if (installed !== undefined) return installed
  const picked = pickedTarget(path, syscall)
  const listing = createListing()
  let confined = ''
  let names: readonly string[]
  let kinds: Listed['kinds']
  let statOf: (name: string) => Promise<FileStat | undefined>
  /** Whether the entry is a symbolic link the shim keeps (links.ts); only the app's own files hold any. */
  let isLink: (name: string, stat: FileStat | undefined) => Promise<boolean> = async () => false
  // Taken before any entry is looked at, for the links the looks may bury.
  const since = tableVersion()
  const ancestor = picked === undefined ? ancestorOf(pathText(path)) : undefined
  if (ancestor !== undefined) {
    confined = ancestor.path
    names = [ancestor.child]
    statOf = async () => ancestorStat()
  } else if (picked !== undefined) {
    ;({ names, kinds } = await listPickedKinds(picked, async () => await pickedReaddir(picked, syscall)))
    statOf = async (name) => await listing.stat(
      async () => await picked.ops.entryStat(join(picked.rel, name)), { syscall: 'lstat', path: join(picked.text, name) }
    )
  } else {
    confined = await confine(path, syscall)
    let inApp = confined
    const onDisk = isRootPath(confined) ? await listRootDisk(syscall) : undefined
    if (isRootPath(confined) && onDisk === undefined) {
      const root = await listRoot(syscall)
      names = [...root.keys()]
      statOf = async (name) => root.get(name)
    } else {
      if (onDisk !== undefined) ({ names, kinds } = onDisk)
      else {
        const listed = await throughNewLinks(path, syscall, confined, async (at) => await listWhole(at, async () => await listKinds(at, { syscall, path })))
        inApp = confined = listed.confined
        ;({ names, kinds } = listed.value)
        markRoot(inApp)
      }
      statOf = async (name) => await listing.stat(
        async () => await appFs().stat(join(inApp, name)), { syscall: 'lstat', path: join(typeof path === 'string' ? path : inApp, name) }
      )
    }
    isLink = async (name, stat) => stat !== undefined && await linkTargetOf(keyOf(join(inApp, name)), stat, true, since) !== undefined
  }
  if (typeof options === 'object' && options?.withFileTypes === true) {
    const parentPath = typeof path === 'string' ? path : confined
    // A bounded number of entries at a time (entry-kinds.ts): a large folder never meets the origin's call budget in one burst.
    let large = false
    const unsized: string[] = []
    // An empty file may be a link another realm made: the store is asked once for the listing, not once a name.
    if (kinds !== undefined && picked === undefined && ancestor === undefined && names.some((name) => kinds?.get(name)?.isFile === true)) await caughtUp()
    const entries = await listing.each(names, async (name) => {
      const listedAs = await listedStat(kinds?.get(name), picked === undefined && ancestor === undefined ? join(confined, name) : undefined)
      if (listedAs !== undefined) {
        if (picked === undefined && ancestor === undefined) {
          const at = join(confined, name)
          if (listedAs.isFile && kindOf(at) === undefined && recordOf(keyOf(at)) === undefined) unsized.push(at)
          rememberStat(at, listedAs)
        }
        return direntNamed(direntOf(name, parentPath, listedAs), nameIn(name, encodingOf(options)), parentPath)
      }
      const stat = await statOf(name)
      if (stat?.isFile === true && stat.size > PAGE_CAP && picked === undefined) large = true
      const link = await isLink(name, stat)
      const ofTheApp = picked === undefined && ancestor === undefined
      const socket = stat !== undefined && ofTheApp && await isSocketEntry(join(confined, name), stat)
      if (ofTheApp && !link && !socket) rememberStat(join(confined, name), stat)
      return direntNamed(direntOf(name, parentPath, stat, link, socket), nameIn(name, encodingOf(options)), parentPath)
    })
    if (large || await anyLarge(unsized)) await largeSeen()
    return entries
  }
  return names.map((name) => nameIn(name, encodingOf(options)))
}

/** What a stat found: the host's answer, the path it is the answer of (what `ino` and the kept times are keyed by) and, for a link the shim keeps, its target. */
export interface Found {
  readonly stat: FileStat
  readonly identity: string
  readonly linkTarget?: string | undefined
  /** A local server's socket entry (socket-entries.ts). */
  readonly socket?: boolean
}

/** How many files of one listing are looked at for their size. */
const SIZES_LOOKED_AT = 32

/**
 * A listing that says kinds says no sizes. Where the program's synchronous calls would want the helper for a large file and
 * it is not up, the files nothing here has met are looked at, so one that another program put there starts it.
 */
async function anyLarge (files: readonly string[]): Promise<boolean> {
  if (files.length === 0 || !helperMayBeWaitedFor()) return false
  const sizes = await Promise.all(files.slice(0, SIZES_LOOKED_AT).map(async (at) => await appFs().stat(at).then(
    (stat) => { rememberStat(at, stat); return stat.size },
    () => 0 // refused or gone: the read that wants it says so itself
  )))
  return sizes.some((size) => size > PAGE_CAP)
}

async function caughtUp (): Promise<void> {
  await refresh().catch((error: unknown) => { if (isShared()) throw error })
}

/**
 * The stat of an entry whose kind the listing said, so that none is asked: `undefined` for one that is neither a file nor a
 * folder, or (of the app's own files, at `at`) may be a link or a socket entry, which only a stat tells.
 */
async function listedStat (entry: DirectoryEntry | undefined, at: string | undefined): Promise<FileStat | undefined> {
  if (entry === undefined || (!entry.isFile && !entry.isDirectory)) return undefined
  if (at !== undefined && entry.isFile) {
    const key = keyOf(at)
    if (linkAt(key) !== undefined) return undefined
    await loadRecord(key)
    if (recordOf(key)?.socket === true) return undefined
  }
  return { size: 0, isFile: entry.isFile, isDirectory: entry.isDirectory, mtimeMs: 0 }
}

/** A listing made again when names were being made or removed under it, which could leave one out. */
async function listWhole<T> (at: string, list: () => Promise<T>): Promise<T> {
  for (let round = 0; ; round += 1) {
    const before = tableVersion()
    const names = await list()
    if (!isShared() || round === ROUNDS) return names
    await refresh()
    if (tableVersion() === before) return names
  }
}

/** `lstat`'s answer for `confined`: a name of a hard link answers its data file, and a symbolic link with two names answers as the link, counted with the other. */
async function nameStat (path: PathLike, syscall: string, confined: string, statAt: (at: string) => Promise<FileStat>): Promise<Found> {
  for (let round = 0; ; round += 1) {
    const since = tableVersion()
    const { value: stat } = await throughNewLinks(path, syscall, confined, statAt, undefined, false)
    const key = keyOf(confined)
    await loadRecord(key)
    markRoot(confined)
    const linkTarget = await linkTargetOf(key, stat, false, since)
    const socket = await isSocketEntry(confined, stat)
    const group = entryAt(key)?.hard
    if (group === undefined) return { stat, identity: confined, linkTarget, socket }
    const identity = dataKeyOf(group)
    if (linkTarget !== undefined) return { stat, identity, linkTarget, socket }
    await loadRecord(identity)
    try {
      return { stat: await statAt(identity), identity, socket }
    } catch (error) {
      // The bytes went back under the last name since the store was asked.
      if ((error as { code?: string }).code !== 'ENOENT' || round === ROUNDS) throw error
    }
  }
}

/** The stat that `stat`, `lstat` and `utimes` and its family are made of; `syscall` is the call Node names in the errors of the one that asked. */
export async function findStat (path: PathLike, syscall: string, follows: boolean): Promise<Found> {
  const picked = pickedTarget(path, syscall)
  if (picked !== undefined) return { stat: await pickedStat(picked), identity: picked.path }
  const installed = systemFound(path, syscall)
  if (installed !== undefined) return installed
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) return { stat: ancestorStat(), identity: ancestor.path }
  let confined = await confine(path, syscall, follows)
  if (isRootPath(confined)) return { stat: rootStat(), identity: confined }
  const statAt = async (at: string): Promise<FileStat> => {
    const since = tableVersion()
    return await guarded(async () => await appFs().stat(at), { syscall, path }).catch(async (error: unknown) => {
      if (!follows) forgetMissing(keyOf(at), since)
      await throughFile(at, error, { syscall, path })
      throw error
    })
  }
  if (!follows) return await nameStat(path, syscall, confined, statAt)
  // An empty file may be a link another realm made: it is followed once the table names it.
  const found = await throughNewLinks(path, syscall, confined, async (at) => isRootPath(at) ? rootStat() : await statAt(at), isEmptyFile)
  const { value: stat } = found
  confined = found.confined
  await loadRecord(keyOf(confined))
  markRoot(confined)
  const socket = await isSocketEntry(confined, stat)
  if (!socket) rememberStat(confined, stat)
  return { stat, identity: confined, socket }
}

/**
 * `stat` follows the links of the app's files (links.ts) and answers for what they lead to. `lstat` leaves the last
 * component alone: a link answers as one (`isSymbolicLink()`, its target's length as the size), any other entry as `stat` does.
 */
export async function doStat (path: PathLike, syscall: 'stat' | 'lstat' = 'stat'): Promise<NodeStats> {
  const { stat, identity, linkTarget, socket } = await findStat(path, syscall, syscall === 'stat')
  if (stat.isFile && stat.size > PAGE_CAP) await largeSeen()
  return toNodeStats(stat, identity, linkTarget, socket)
}

/**
 * `utimes`, and `lutimes` which leaves a link alone, with the times already read as seconds (timestamp.ts): the file must
 * exist, and the times are kept for it (times.ts).
 */
export async function doUtimes (path: PathLike, atime: number, mtime: number, syscall: 'utime' | 'lutime'): Promise<void> {
  const found = await findStat(path, syscall, syscall === 'utime')
  const { identity } = found
  let { stat } = found
  checkTimes(atime, mtime, syscall, pathText(path))
  const read = async (): Promise<FileStat> => await guarded(async () => await appFs().stat(identity), { syscall, path })
  let written: FileStat | undefined
  if (found.linkTarget === undefined && onDisk(identity) && await diskUtimes(identity, diskTimes(atime, mtime), { syscall, path })) written = await read()
  else if (stat.isDirectory && touches(identity, mtime) && await touch(identity)) stat = await read()
  keepTimes(identity, stat, atime, mtime, syscall, pathText(path), written)
  await flushRecords()
}

/** Node's error for `rm` of a folder with no `recursive`: a `SystemError` naming the path. */
export function pathIsDirectoryError (path: PathLike): Error {
  const text = pathText(path)
  const info = { code: 'EISDIR', message: 'is a directory', path: text, syscall: 'rm', errno: 21 }
  const error = new Error(`Path is a directory: rm returned EISDIR (is a directory) ${text}`)
  error.name = 'SystemError'
  return Object.assign(error, { code: 'ERR_FS_EISDIR', info, errno: 21, syscall: 'rm', path: text })
}

/** The failures Node's `rm` asks again after. */
const RETRIED = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM'])

/**
 * Node's retry loop of `rm` and of a recursive `rmdir`: one of `RETRIED` is asked again `maxRetries` times, `retryDelay`
 * milliseconds longer each time, and a target that is gone by then is a removal done. A tree is removed by one broker call, so
 * the retries are of the whole removal, where Node counts them for each entry.
 */
async function withRetries (options: RemovalOptions, remove: () => Promise<void>): Promise<void> {
  for (let retries = 0; ;) {
    try {
      await remove()
      return
    } catch (error) {
      const { code } = error as { code?: string }
      if (code !== undefined && RETRIED.has(code) && retries < options.maxRetries) {
        retries++
        await new Promise((resolve) => setTimeout(resolve, retries * options.retryDelay))
      } else if (code === 'ENOENT' && retries > 0) {
        return
      } else {
        throw error
      }
    }
  }
}

/**
 * `rm`. `force` and `recursive` are Node's, not the broker's: `force` is applied here, by ignoring ENOENT, and never
 * forwarded. Without `recursive` Node looks first (`lstat`): a missing path fails `ENOENT` and a folder `ERR_FS_EISDIR`, and
 * so does this.
 */
export async function doRm (path: PathLike, opts: unknown): Promise<void> {
  const options: RemovalOptions = removalOptions(opts, true)
  const picked = pickedTarget(path, 'rm')
  const confined = picked === undefined ? await confine(path, 'rm', false) : ''
  if (picked === undefined && isRootPath(confined)) rootNotRemovableError('rm')
  // The broker hears `recursive` as the caller spelled it, and nothing when the caller gave none.
  const given = (opts as { recursive?: boolean } | undefined)?.recursive
  const brokerOpts = given === undefined ? undefined : { recursive: given }
  try {
    if (!options.recursive) {
      const stat = picked !== undefined
        ? await pickedStat(picked)
        : await guarded(async () => await appFs().stat(confined), { syscall: 'lstat', path })
      if (stat.isDirectory) throw pathIsDirectoryError(path)
    }
    if (picked === undefined) pageHooks.removing(confined)
    await withRetries(options, async () => {
      if (picked !== undefined) {
        await pickedRm(picked, brokerOpts)
        return
      }
      // Node's rm reports a missing path from the lstat it makes first.
      const call = { syscall: 'lstat', path }
      const plainly = async (): Promise<void> => { await guarded(async () => { await appFs().rm(confined, brokerOpts) }, call) }
      if (options.recursive) await removeTree(confined, call, plainly)
      else await removeOne(confined, call, plainly)
    })
  } catch (error) {
    if (options.force && (error as { code?: string }).code === 'ENOENT') return
    throw error
  }
  if (picked === undefined) {
    pageHooks.removed(confined)
    await dropRecordsUnder(confined)
    announce(confined, 'rename', true)
  }
}

/** A removal took `confined` and what was inside it: the times and modes kept there go too. */
async function dropRecordsUnder (confined: string): Promise<void> {
  await loadRecords()
  followRemoval(confined)
  dropTimesUnder(confined)
  await flushRecords().catch(() => {})
}

/**
 * Real Node's legacy rmdir: `ENOENT` if the path is missing, `ENOTDIR` if it
 * names a file, `ENOTEMPTY` if the directory has entries. `orivon.fs.rmdir`
 * answers all three in one step. A browser without it is looked at with `stat`
 * and `readdir` first and then asked for `rm` with `recursive`, since its `rm`
 * without it refuses an empty folder as it does a full one.
 * `{ recursive: true }` skips every check and removes the whole tree, same
 * as `rm`'s own option.
 */
export async function doRmdir (path: PathLike, opts: unknown, viaPromise = false): Promise<void> {
  const options = removalOptions(opts, false)
  if (options.recursive) warnRecursiveRmdir()
  const picked = pickedTarget(path, 'rmdir')
  if (picked !== undefined) {
    // Only a recursive removal is asked again, as in Node.
    if (options.recursive) await withRetries(options, async () => { await pickedRmdir(picked, options) })
    else await removePickedFolder(picked, { syscall: 'rmdir', path })
    return
  }
  const confined = await confine(path, 'rmdir', false)
  if (isRootPath(confined)) rootNotRemovableError('rmdir')
  const call = { syscall: 'rmdir', path }
  if (options.recursive) {
    // Node looks before it removes a tree: a missing path is ENOENT (an `lstat`, or a `stat` for the promise form), a file ENOTDIR.
    const found = await guarded(async () => await appFs().stat(confined), { syscall: viaPromise ? 'stat' : 'lstat', path })
    if (!found.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'rmdir', pathText(path))
    pageHooks.removing(confined)
    await withRetries(options, async () => {
      await removeTree(confined, call, async () => { await guarded(async () => { await appFs().rm(confined, { recursive: true }) }, call) })
    })
    pageHooks.removed(confined)
    await dropRecordsUnder(confined)
    announce(confined, 'rename', true)
    return
  }
  try {
    await removeEmptyFolder(confined, path, call)
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOTEMPTY' || !await clearProbes(confined)) throw error
    await removeEmptyFolder(confined, path, call)
  }
}

/** `rmdir` of one of the app's own folders, without `recursive`. */
async function removeEmptyFolder (confined: string, path: PathLike, call: FsCall): Promise<void> {
  const removed = async (): Promise<void> => {
    pageHooks.removed(confined)
    await dropRecordsUnder(confined)
    announce(confined, 'rename', true)
  }
  // One step where the browser has it, but not over links the shim keeps, which the clearing removes whatever the folder holds.
  if (!isShared() && !touchesLinks(keyOf(confined))) {
    const none = new Error('no rmdir')
    try {
      pageHooks.removing(confined)
      await removeTree(confined, call, async () => { if (!await diskRmdir(confined, call)) throw none })
      await removed()
      return
    } catch (error) {
      if (error !== none) throw error
    }
  }
  const stat = await guarded(async () => await appFs().stat(confined), call)
  if (!stat.isDirectory) throw fsError('ENOTDIR', 'not a directory', 'rmdir', pathText(path))
  const entries = await guarded(async () => await appFs().readdir(confined), call)
  if (entries.length > 0) throw fsError('ENOTEMPTY', 'directory not empty', 'rmdir', pathText(path))
  pageHooks.removing(confined)
  // Where links are kept, the looks above see them; the folder itself still goes in one step, so a file saved since then keeps it.
  await removeTree(confined, call, async () => {
    if (!await diskRmdir(confined, call)) await guarded(async () => { await appFs().rm(confined, { recursive: true }) }, call)
  }, true)
  await removed()
}

const warnOnce = warnedOnce()

/** Node's deprecation warning (DEP0147) for `rmdir` with `recursive`, printed the first time. */
export function warnRecursiveRmdir (): void {
  warnOnce('In future versions of Node.js, fs.rmdir(path, { recursive: true }) will be removed. Use fs.rm(path, { recursive: true }) instead', 'DeprecationWarning', 'DEP0147')
}

/**
 * The real path of anything this shim can stat: `confine` has already followed every link of the app's files (links.ts)
 * and orivon.fs resolves none of its own, so the real path of an existing entry is its confined path under the virtual
 * root, after one `stat` to confirm it exists (`ENOENT` otherwise). The root itself always exists, so it is answered
 * locally, like every other root call (`root.ts`).
 */
export async function doRealpath (path: PathLike): Promise<string> {
  const picked = pickedTarget(path, 'lstat')
  if (picked !== undefined) {
    await pickedStat(picked)
    return picked.path
  }
  const installed = systemRealpath(path)
  if (installed !== undefined) return installed
  const ancestor = ancestorOf(pathText(path))
  if (ancestor !== undefined) return ancestor.path
  const confined = await confine(path, 'lstat', 'names')
  if (isRootPath(confined)) return VIRTUAL_ROOT
  const found = await throughNewLinks(path, 'lstat', confined, async (at) => await guarded(async () => await appFs().stat(at), { syscall: 'lstat', path }), undefined, 'names')
  return join(VIRTUAL_ROOT, found.confined)
}

/** Windows puts a folder renamed onto a file in the file's place, and the file is lost: Linux's answer is given before the disk is asked. */
export function assertNoFolderOverFile (source: FileStat | undefined, target: FileStat | undefined, from: PathLike, to: PathLike): void {
  if (source?.isDirectory === true && target?.isDirectory === false) throw fsError('ENOTDIR', 'not a directory', 'rename', pathText(from), pathText(to))
}

export async function doRename (from: PathLike, to: PathLike): Promise<void> {
  const pickedFrom = pickedTarget(from, 'rename')
  const pickedTo = pickedTarget(to, 'rename')
  if (pickedFrom !== undefined || pickedTo !== undefined) { await pickedRename(pickedFrom, pickedTo, pathText(from)); return }
  // A path outside the app's files on either side is refused before anything is asked, the link table included.
  toConfinedPath(from, 'rename')
  toConfinedPath(to, 'rename')
  const source = await confine(from, 'rename', false)
  const target = await confine(to, 'rename', false)
  if (isRootPath(source) || isRootPath(target)) rootNotRemovableError('rename')
  pageHooks.removing(target)
  const call = { syscall: 'rename', path: from, dest: to }
  if (onWindows()) {
    const fs = appFs()
    const [folder, file] = await Promise.all([source, target].map(async (path) => await guarded(async () => await fs.stat(path)).catch(() => undefined)))
    assertNoFolderOverFile(folder, file, from, to)
  }
  await guarded(async () => { await loadRecordsToMove(source, async () => (await appFs().stat(source)).isDirectory) }, call)
  /** Set where the open files were told of the rename as it was made (open-moves.ts). */
  let followed = false
  // Where the names have links the change is made through the page's twin, which tells the open files itself. Told a
  // second time, they would take the file now at `target` for one that was renamed over.
  let told = false
  const heard = (from: string, to: string): void => { told ||= from === source && to === target }
  twinRenames.add(heard)
  const fs = appFs()
  let moved = false
  try {
    if (!onWindows()) moved = await renameOne(source, target, call, async () => { await guarded(async () => { await fs.rename(source, target) }, call) })
    else {
      await loadRecords()
      const refused = (error: unknown): never => { throw toFsError(error, call) }
      // Each rename it takes is one of names, which may have links by then: a wait between two is made without the token of their store.
      await renameWithOpenFiles(source, target, {
        rename: async (from, to) => { moved = await renameOne(from, to, call, async () => { await fs.rename(from, to).catch(refused) }) },
        rm: async (path) => { await removeOne(path, call, async () => { await fs.rm(path).catch(refused) }) },
        stat: async (path) => await fs.stat(path).catch((error: unknown) => (error as { code?: unknown }).code === 'notFound' ? undefined : refused(error))
      }, () => {
        if (!moved) return
        followRename(source, target)
        followed = true
      })
    }
  } finally {
    twinRenames.delete(heard)
  }
  if (!moved) return
  if (!told) pageHooks.moved(source, target)
  if (!followed) followRename(source, target)
  moveTimes(source, target)
  await flushRecords().catch(() => {})
  announce(source, 'rename', true)
  announceRenamedTo(target)
  // A large file put in place by another program is first seen here. Last, so the wait holds back neither what is kept for the file nor its watchers.
  if (helperMayBeWaitedFor()) {
    const stat = await appFs().stat(target).catch(() => undefined)
    if (stat?.isFile === true && stat.size > PAGE_CAP) await largeSeen()
  }
}

/** Real Node's fs.unlink never takes a `recursive` option -- orivon.fs has no separate unlink primitive, so this rides fs.rm with none given, failing on a directory the same non-recursive way rm's own callers already do. */
export async function doUnlink (path: PathLike): Promise<void> {
  const picked = pickedTarget(path, 'unlink')
  if (picked !== undefined) { await pickedRm(picked, undefined); return }
  const confined = await confine(path, 'unlink', false)
  if (isRootPath(confined)) rootNotRemovableError('unlink')
  pageHooks.removing(confined)
  const call = { syscall: 'unlink', path }
  await removeOne(confined, call, async () => { await guarded(async () => { await appFs().rm(confined) }, call) })
  pageHooks.removed(confined)
  await loadRecord(keyOf(confined))
  followRemoval(confined)
  setRecord(keyOf(confined), null)
  await flushRecords().catch(() => {})
  announce(confined, 'rename', true)
}

/** The bits of `access`'s mode that ask for a permission: R_OK, W_OK and X_OK. F_OK, and anything else, asks for existence. */
export const permissionsAsked = (mode: unknown): number => typeof mode === 'number' ? mode & 7 : 0

/**
 * A permission is answered from the mode the shim keeps (modes.ts), which nothing else enforces. A pick and the folders
 * above the app's own keep none, so for them every mode checks existence.
 */
export async function doAccess (path: PathLike, syscall = 'access', mode?: unknown): Promise<void> {
  if (systemAccess(path, syscall, mode)) return
  const picked = pickedTarget(path, syscall)
  if (picked !== undefined) { await pickedStat(picked); return }
  if (ancestorOf(pathText(path)) !== undefined) return
  const confined = await confine(path, syscall)
  if (isRootPath(confined)) return
  const wanted = permissionsAsked(mode)
  if (wanted === 0) {
    await throughNewLinks(path, syscall, confined, async (at) => {
      if (isRootPath(at)) return
      await guarded(async () => await appFs().stat(at), { syscall, path })
        .catch(async (error: unknown) => { await throughFile(at, error, { syscall, path }); throw error })
    })
    return
  }
  const { stat, identity } = await findStat(path, syscall, true)
  if (!permits(wanted, identity, stat)) throw fsError('EACCES', 'permission denied', syscall, pathText(path))
}

/** The target of the link at `path`, or `undefined` when the path exists and is not one. Picks, the root and the directories above it exist and hold none. */
async function linkTargetAt (path: PathLike, text: string): Promise<string | undefined> {
  try {
    if (pickedTarget(path, 'readlink') !== undefined || ancestorOf(text) !== undefined || systemEntry(text) !== undefined) {
      await doAccess(path, 'readlink')
      return undefined
    }
    const confined = await confine(path, 'readlink', false)
    if (isRootPath(confined)) return undefined
    const since = tableVersion()
    const { value: stat } = await throughNewLinks(path, 'readlink', confined, async (at) => await guarded(async () => await appFs().stat(at), { syscall: 'readlink', path })
      .catch((error: unknown) => { forgetMissing(keyOf(at), since); throw error }), undefined, false)
    return await linkTargetOf(keyOf(confined), stat, false, since)
  } catch (error) {
    throw asReadlinkError(error, text)
  }
}

/** A link's target as `readlink` returns it: the text as written, or its bytes for `buffer`, or encoded as asked. */
export function linkTargetResult (target: string, encoding: string | null | undefined): string | Buffer {
  if (encoding === undefined || encoding === null || encoding.toLowerCase() === 'utf8' || encoding.toLowerCase() === 'utf-8') return target
  return encoding === 'buffer' ? Buffer.from(target) : decode(Buffer.from(target), encoding) as string
}

/** The check Node makes of `readlink`'s encoding before it looks at the path. */
export function assertLinkEncoding (encoding: string | null | undefined): void {
  if (encoding !== 'buffer') decode(new Uint8Array(0), encoding)
}

/**
 * `readlink`: the target of a symbolic link the shim keeps (links.ts), as written when it was made. A path that
 * exists and is not one is `EINVAL`, a missing one `ENOENT`, both in Node's shape. Existence is the stat of the
 * path's own file, the last component not followed, so confinement, picked paths and the directories above the root
 * answer here as for every other call. The async forms never throw: a write helper's `readlink(path).catch(() => null)`
 * is how it learns that a new file is not a link. README.md's Design notes has the rest.
 */
export async function doReadlink (path: PathLike, options?: ReadFileOptions | string | null): Promise<string | Buffer> {
  const text = pathText(path)
  const encoding = encodingOf(options)
  assertLinkEncoding(encoding)
  const target = await linkTargetAt(path, text)
  if (target === undefined) throw notALinkError(text)
  return linkTargetResult(target, encoding)
}

/**
 * `symlink(target, path)`: the link's entry file (link-changes.ts) and the empty file at `path`, made holding the store's
 * token, so of two calls for one path one makes the link and the other fails. `target` is stored as written. A path that exists, a
 * link included, is `EEXIST`, a folder that does not is `ENOENT`, and a path under the picked namespace is `EPERM`:
 * a pick holds no entry files. The link may point anywhere; where it leads is judged each time it is followed.
 */
export async function doSymlink (target: PathLike, path: PathLike): Promise<void> {
  const to = pathText(target)
  const at = pathText(path)
  const refuse = (code: string, description: string): Error => fsError(code, description, 'symlink', to, at)
  if (to === '') throw refuse('ENOENT', 'no such file or directory')
  if (tooLong(to)) throw refuse('ENAMETOOLONG', 'name too long')
  if (resolvePickedPath(at) !== undefined) throw refuse('EPERM', 'operation not permitted')
  if (ancestorOf(at) !== undefined) throw refuse('EEXIST', 'file already exists')
  const confined = await confine(path, 'symlink', false)
  if (isRootPath(confined)) throw refuse('EEXIST', 'file already exists')
  await changeFor({ syscall: 'symlink', path: target, dest: path }, ['symlinking', keyOf(confined), to])
  announce(confined, 'rename')
}
