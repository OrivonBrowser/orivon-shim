// Node's fs.Stats, fs.BigIntStats and fs.Dirent, built the way Node builds them (lib/internal/fs/utils.js): the Stats
// pair are functions with a prototype chain, so `Stats.call(this, ...)` of an older library works, a subclass extends
// them, and the date fields are the lazy accessors Node has. The contract's FileStat (handles.ts) has isFile and
// isDirectory as plain booleans and a `mtimeMs` number, because the wire format has no reason to carry a method;
// webtorrent's own torrent.js calls `stat.mtime.getTime()`, which a plain `mtimeMs` field would not satisfy.

import { onePlace } from '../../shim-electron/picked-places.js'
import type { FileStat } from '../../contracts/handles.js'
import { modeOf } from './modes.js'
import { linkCount } from './links.js'
import { keptTimes } from './times.js'
import { systemMode } from '../system-programs.js'

interface StatsFields<Value extends number | bigint> {
  readonly dev: Value
  readonly ino: Value
  readonly mode: Value
  readonly nlink: Value
  readonly uid: Value
  readonly gid: Value
  readonly rdev: Value
  readonly size: Value
  readonly blksize: Value
  readonly blocks: Value
  readonly atimeMs: Value
  readonly mtimeMs: Value
  readonly ctimeMs: Value
  readonly birthtimeMs: Value
  readonly atime: Date
  readonly mtime: Date
  readonly ctime: Date
  readonly birthtime: Date
  isFile (): boolean
  isDirectory (): boolean
  isSymbolicLink (): boolean
  isBlockDevice (): boolean
  isCharacterDevice (): boolean
  isFIFO (): boolean
  isSocket (): boolean
}

/** What `stat` answers: the fields of `fs.Stats`. */
export interface NodeStats extends StatsFields<number> {}

/** What `stat` answers with `{ bigint: true }`: the fields of Node's `BigIntStats`, with the times in nanoseconds as well. */
export interface NodeBigIntStats extends StatsFields<bigint> {
  readonly atimeNs: bigint
  readonly mtimeNs: bigint
  readonly ctimeNs: bigint
  readonly birthtimeNs: bigint
}

/** `fs.Stats` as `new fs.Stats(dev, mode, ...)` reads: every argument is stored as given. */
export interface StatsConstructor {
  new (dev?: number, mode?: number, nlink?: number, uid?: number, gid?: number, rdev?: number, blksize?: number, ino?: number, size?: number, blocks?: number, atimeMs?: number, mtimeMs?: number, ctimeMs?: number, birthtimeMs?: number): NodeStats
  readonly prototype: NodeStats
}

const S_IFMT = 0o170000
const S_IFREG = 0o100000
const S_IFDIR = 0o040000
const S_IFCHR = 0o020000
const S_IFBLK = 0o060000
const S_IFIFO = 0o010000
const S_IFLNK = 0o120000
const S_IFSOCK = 0o140000
const BLOCK_SIZE = 4096
const NANOSECONDS_PER_MS = 1_000_000
/** The owner and group of the app's files: the user `process.getuid()` answers. */
const OWNER = 1000

type Instance = Record<string, unknown>
type ModeCheck = (this: Instance, property: number) => boolean

/** Node's own date from milliseconds: rounded, and `Invalid Date` for what is not a time. */
function dateFromMs (ms: unknown): Date {
  return new Date(Math.round(Number(ms)))
}

function StatsBase (this: Instance, dev: unknown, mode: unknown, nlink: unknown, uid: unknown, gid: unknown, rdev: unknown, blksize: unknown, ino: unknown, size: unknown, blocks: unknown): void {
  this.dev = dev
  this.mode = mode
  this.nlink = nlink
  this.uid = uid
  this.gid = gid
  this.rdev = rdev
  this.blksize = blksize
  this.ino = ino
  this.size = size
  this.blocks = blocks
}

// Assigned to the prototype, as Node assigns them: enumerable and unnamed.
type Checked = Instance & { _checkModeProperty: ModeCheck }
StatsBase.prototype.isDirectory = function (this: Checked) { return this._checkModeProperty(S_IFDIR) }
StatsBase.prototype.isFile = function (this: Checked) { return this._checkModeProperty(S_IFREG) }
StatsBase.prototype.isBlockDevice = function (this: Checked) { return this._checkModeProperty(S_IFBLK) }
StatsBase.prototype.isCharacterDevice = function (this: Checked) { return this._checkModeProperty(S_IFCHR) }
StatsBase.prototype.isSymbolicLink = function (this: Checked) { return this._checkModeProperty(S_IFLNK) }
StatsBase.prototype.isFIFO = function (this: Checked) { return this._checkModeProperty(S_IFIFO) }
StatsBase.prototype.isSocket = function (this: Checked) { return this._checkModeProperty(S_IFSOCK) }

/** One of the `atime`, `mtime`, `ctime` and `birthtime` accessors: the Date of the `...Ms` field, made on first read and then an own property. `define` sets the own value, with the name spelled out where it is written. */
function lazyDate (field: string, define: (stats: Instance, value: unknown) => void): PropertyDescriptor {
  return {
    enumerable: true,
    configurable: true,
    get (this: Instance) {
      const value = dateFromMs(this[`${field}Ms`])
      this[field] = value
      return value
    },
    set (this: Instance, value: unknown) {
      define(this, value)
    }
  }
}

function lazyDates (): PropertyDescriptorMap {
  return {
    atime: lazyDate('atime', (stats, value) => { Object.defineProperty(stats, 'atime', { value, writable: true }) }),
    mtime: lazyDate('mtime', (stats, value) => { Object.defineProperty(stats, 'mtime', { value, writable: true }) }),
    ctime: lazyDate('ctime', (stats, value) => { Object.defineProperty(stats, 'ctime', { value, writable: true }) }),
    birthtime: lazyDate('birthtime', (stats, value) => { Object.defineProperty(stats, 'birthtime', { value, writable: true }) })
  }
}

function Stats (this: Instance, dev: unknown, mode: unknown, nlink: unknown, uid: unknown, gid: unknown, rdev: unknown, blksize: unknown, ino: unknown, size: unknown, blocks: unknown, atimeMs: unknown, mtimeMs: unknown, ctimeMs: unknown, birthtimeMs: unknown): void {
  StatsBase.call(this, dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks)
  this.atimeMs = atimeMs
  this.mtimeMs = mtimeMs
  this.ctimeMs = ctimeMs
  this.birthtimeMs = birthtimeMs
}
Object.setPrototypeOf(Stats.prototype, StatsBase.prototype)
Object.setPrototypeOf(Stats, StatsBase)
// orivon:locked-global -- the object is the prototype of the shim's own Stats class, never a page global
Object.defineProperties(Stats.prototype, lazyDates())
Stats.prototype._checkModeProperty = function (this: Instance, property: number): boolean {
  return ((this.mode as number) & S_IFMT) === property
}

function BigIntStats (this: Instance, dev: unknown, mode: unknown, nlink: unknown, uid: unknown, gid: unknown, rdev: unknown, blksize: unknown, ino: unknown, size: unknown, blocks: unknown, atimeNs: bigint, mtimeNs: bigint, ctimeNs: bigint, birthtimeNs: bigint): void {
  StatsBase.call(this, dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks)
  this.atimeMs = atimeNs / BigInt(NANOSECONDS_PER_MS)
  this.mtimeMs = mtimeNs / BigInt(NANOSECONDS_PER_MS)
  this.ctimeMs = ctimeNs / BigInt(NANOSECONDS_PER_MS)
  this.birthtimeMs = birthtimeNs / BigInt(NANOSECONDS_PER_MS)
  this.atimeNs = atimeNs
  this.mtimeNs = mtimeNs
  this.ctimeNs = ctimeNs
  this.birthtimeNs = birthtimeNs
}
Object.setPrototypeOf(BigIntStats.prototype, StatsBase.prototype)
Object.setPrototypeOf(BigIntStats, StatsBase)
// orivon:locked-global -- the object is the prototype of the shim's own BigIntStats class, never a page global
Object.defineProperties(BigIntStats.prototype, lazyDates())
BigIntStats.prototype._checkModeProperty = function (this: Instance, property: number): boolean {
  return ((this.mode as bigint) & BigInt(S_IFMT)) === BigInt(property)
}

// Node's classes are called by these names; a minified bundle renames the function that makes each.
Object.defineProperty(Stats, 'name', { value: 'Stats', configurable: true })
Object.defineProperty(BigIntStats, 'name', { value: 'BigIntStats', configurable: true })

const NewStats = Stats as unknown as StatsConstructor
const NewBigIntStats = BigIntStats as unknown as new (...args: readonly unknown[]) => NodeBigIntStats

let warned = false

/**
 * `fs.Stats`, which Node deprecates (DEP0180): a `new` of it, or a call that borrows its constructor, warns once and
 * then does what the class does. The wrapper takes the class's prototype, so an instance a `stat` answered is an
 * `instanceof` it, and answers without the warning, as Node's own `stat` does.
 */
const deprecated = function (this: unknown, ...args: unknown[]): unknown {
  if (!warned) {
    warned = true
    const host = (globalThis as { process?: { noDeprecation?: boolean, emitWarning?: (warning: string, type: string, code: string) => void } }).process
    if (host?.noDeprecation !== true) host?.emitWarning?.('fs.Stats constructor is deprecated.', 'DeprecationWarning', 'DEP0180')
  }
  if (new.target !== undefined) return Reflect.construct(Stats, args, new.target)
  return Reflect.apply(Stats, this, args)
}
Object.setPrototypeOf(deprecated, Stats)
deprecated.prototype = Stats.prototype
Object.defineProperty(deprecated, 'length', { value: Stats.length, configurable: true })
// Node's `fs.Stats` is the wrapper itself, and it is called `deprecated` there.
Object.defineProperty(deprecated, 'name', { value: 'deprecated', configurable: true })

/** `fs.Stats`. */
export const FsStats = deprecated as unknown as StatsConstructor

/** FNV-1a over the confined path, kept below 2^53 so it stays a safe integer. */
export function inodeOf (identity: string): number {
  let high = 0x811c9dc5
  let low = 0x01000193
  for (let i = 0; i < identity.length; i++) {
    high = Math.imul(high ^ identity.charCodeAt(i), 0x01000193)
    low = Math.imul(low + identity.charCodeAt(i), 0x85ebca6b) ^ (high >>> 13)
  }
  return (((high >>> 0) & 0x1fffff) * 0x100000000) + (low >>> 0) || 1
}

/**
 * `identity` is the confined path the stat was taken of: two stats of one path
 * agree on `ino`, and two paths differ. orivon.fs reports only size, kind and
 * mtime, so every other field is a fixed, plausible answer (README.md's Design
 * notes has the list): the mode is the kept one (modes.ts) or the usual one, and atime, ctime and birthtime follow mtime
 * unless the store says otherwise (times.ts). `linkTarget` is given for the stat of a symbolic link
 * (links.ts): the entry reads as a link whose size is its target's byte length, with the mode `lstat` gives a link.
 * orivon.fs never reports a symlink as its own kind (handle-contracts.md's FileHandle section: symlinks that would
 * escape confinement are denied before any access, and one that does not escape resolves transparently to whatever it
 * points at); only a link the shim keeps itself (links.ts) is one.
 */
export function toNodeStats (stat: FileStat, identity = '', linkTarget?: string, socket = false): NodeStats {
  const link = linkTarget !== undefined
  // A socket entry (socket-entries.ts) is a file that holds a mark: it reads as the empty socket file Node's is.
  const size = socket ? 0 : link ? new TextEncoder().encode(linkTarget).length : stat.size
  const times = keptTimes(identity, stat)
  return new NewStats(
    1,
    systemMode(identity) ?? (socket ? S_IFSOCK | 0o755 : link ? S_IFLNK | 0o777 : (stat.isDirectory ? S_IFDIR : S_IFREG) | modeOf(identity, stat.isDirectory, stat)),
    linkCount(identity),
    OWNER,
    OWNER,
    0,
    BLOCK_SIZE,
    inodeOf(onePlace(identity)),
    size,
    link ? 0 : Math.ceil(size / BLOCK_SIZE) * (BLOCK_SIZE / 512),
    times?.atimeMs ?? stat.mtimeMs,
    times?.mtimeMs ?? stat.mtimeMs,
    times?.ctimeMs ?? stat.mtimeMs,
    times?.birthtimeMs ?? stat.mtimeMs
  )
}

/** Milliseconds, fractions kept, as nanoseconds: a millisecond count past 2^53 / 10^6 has no exact float, so the whole part goes through BigInt. */
function nanosecondsOf (ms: number): bigint {
  const whole = Math.trunc(ms)
  return BigInt(whole) * BigInt(NANOSECONDS_PER_MS) + BigInt(Math.round((ms - whole) * NANOSECONDS_PER_MS))
}

/** The same answer as `{ bigint: true }` gives it: every number a bigint, and the times in nanoseconds beside the milliseconds. */
export function toBigIntStats (stats: NodeStats): NodeBigIntStats {
  const whole = (value: number): bigint => BigInt(Math.trunc(value))
  return new NewBigIntStats(
    whole(stats.dev), whole(stats.mode), whole(stats.nlink), whole(stats.uid), whole(stats.gid), whole(stats.rdev),
    whole(stats.blksize), whole(stats.ino), whole(stats.size), whole(stats.blocks),
    nanosecondsOf(stats.atimeMs), nanosecondsOf(stats.mtimeMs), nanosecondsOf(stats.ctimeMs), nanosecondsOf(stats.birthtimeMs)
  )
}

/** What `stat`, `lstat` and `fstat` take as options. */
export interface StatOptions { bigint?: boolean }

/**
 * `options.bigint`, as Node reads it: only `true` asks for bigints, a string or a number as options asks for nothing,
 * and `null` is the TypeError reading its property raises.
 */
export function wantsBigInt (options: unknown): boolean {
  return options === undefined ? false : (options as StatOptions).bigint === true
}

/** The answer of a stat in the form its options ask for. */
export function statsFor (stats: NodeStats, bigint: boolean): NodeStats | NodeBigIntStats {
  return bigint ? toBigIntStats(stats) : stats
}

/** Node's all-zero `Stats` (`BigIntStats` for `bigint`): what a poll of a path that is not there hands the listener, made as any other and without the deprecation warning of `new fs.Stats`. */
export function zeroedStats (bigint: boolean): NodeStats | NodeBigIntStats {
  return bigint
    ? new NewBigIntStats(0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n)
    : new NewStats(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
}

// The type of an entry, as libuv numbers them (UV_DIRENT_*).
const UV_DIRENT_UNKNOWN = 0
const UV_DIRENT_FILE = 1
const UV_DIRENT_DIR = 2
const UV_DIRENT_LINK = 3
const UV_DIRENT_FIFO = 4
const UV_DIRENT_SOCKET = 5
const UV_DIRENT_CHAR = 6
const UV_DIRENT_BLOCK = 7

const kType = Symbol('type')

/** The type of an entry whose kind is not asked yet (`lazyDirent`), and how each such entry asks. */
const UNASKED = -1
const asks = new WeakMap<Dirent, () => number>()

function typeOf (entry: Dirent): number {
  if (entry[kType] === UNASKED) entry[kType] = (asks.get(entry) as () => number)()
  return entry[kType]
}

/**
 * `fs.Dirent`, as Node 24 has it: `name`, `parentPath` and the type under a symbol, with no `path` (Node removed it).
 * `readdir(path, { withFileTypes: true })`'s entries are these, made by `direntOf`.
 */
export class Dirent {
  name: string
  parentPath: string;
  [kType]: number

  constructor (name: string, type: number, path: string) {
    this.name = name
    this.parentPath = path
    this[kType] = type
  }

  isDirectory (): boolean { return typeOf(this) === UV_DIRENT_DIR }
  isFile (): boolean { return typeOf(this) === UV_DIRENT_FILE }
  isBlockDevice (): boolean { return typeOf(this) === UV_DIRENT_BLOCK }
  isCharacterDevice (): boolean { return typeOf(this) === UV_DIRENT_CHAR }
  isSymbolicLink (): boolean { return typeOf(this) === UV_DIRENT_LINK }
  isFIFO (): boolean { return typeOf(this) === UV_DIRENT_FIFO }
  isSocket (): boolean { return typeOf(this) === UV_DIRENT_SOCKET }
}

Object.defineProperty(Dirent, 'name', { value: 'Dirent', configurable: true })

/** What `readdir` answers for one entry, and `opendir` reads. */
export type NodeDirent = Dirent

/**
 * The same entry under another name and parent: what `opendir` hands out when the names are read in an encoding (a `Buffer` for
 * `buffer`, a string for the others) or the folder was opened with a path that is not a string (a `Buffer`, as Node's are).
 */
export function direntNamed (entry: Dirent, name: string | Uint8Array, parentPath: string | Uint8Array): Dirent {
  const named = new Dirent(name as string, entry[kType], parentPath as string)
  if (entry[kType] === UNASKED) asks.set(named, () => typeOf(entry))
  return named
}

/** An entry whose kind is asked, once, the first time any of its `is` methods is called. */
export function lazyDirent (name: string, parentPath: string, ask: () => { readonly stat: FileStat | undefined, readonly link: boolean, readonly socket?: boolean }): Dirent {
  const entry = new Dirent(name, UNASKED, parentPath)
  asks.set(entry, () => {
    const { stat, link, socket } = ask()
    return typeFrom(stat, link, socket)
  })
  return entry
}

function typeFrom (stat: FileStat | undefined, link: boolean, socket = false): number {
  if (socket) return UV_DIRENT_SOCKET
  if (link) return UV_DIRENT_LINK
  return stat?.isDirectory === true ? UV_DIRENT_DIR : stat?.isFile === true ? UV_DIRENT_FILE : UV_DIRENT_UNKNOWN
}

/**
 * An entry of `readdir(path, { withFileTypes: true })`. orivon.fs.readdir returns names only, so the kind comes from a
 * stat per entry; an entry that vanished between the two calls reads as neither file nor directory. `link` says the entry
 * is a symbolic link the shim keeps (links.ts): it is neither a file nor a folder, whatever its own file is.
 */
export function direntOf (name: string, parentPath: string, stat: FileStat | undefined, link = false, socket = false): Dirent {
  return new Dirent(name, typeFrom(stat, link, socket), parentPath)
}
