import nodeFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { toNodeStats, type StatsConstructor } from '../stats.js'

describe('toNodeStats', () => {
  it('exposes isFile/isDirectory as callable methods, matching real fs.Stats', () => {
    const stats = toNodeStats({ size: 42, isFile: true, isDirectory: false, mtimeMs: 1_700_000_000_000 })
    expect(stats.isFile()).toBe(true)
    expect(stats.isDirectory()).toBe(false)
    expect(stats.isSymbolicLink()).toBe(false)
  })

  it('exposes a real Date on .mtime, not just mtimeMs -- webtorrent calls stat.mtime.getTime()', () => {
    const stats = toNodeStats({ size: 0, isFile: true, isDirectory: false, mtimeMs: 1_700_000_000_000 })
    expect(stats.mtime).toBeInstanceOf(Date)
    expect(stats.mtime.getTime()).toBe(1_700_000_000_000)
  })

  it('carries size through unchanged', () => {
    expect(toNodeStats({ size: 12345, isFile: true, isDirectory: false, mtimeMs: 0 }).size).toBe(12345)
  })
})

describe('toNodeStats: the full Node field set', () => {
  const file = { size: 5000, isFile: true, isDirectory: false, mtimeMs: 1_700_000_000_123 }

  it('carries every field etag and express.static read', () => {
    const stats = toNodeStats(file, '/a/b.txt')
    for (const key of ['dev', 'ino', 'mode', 'nlink', 'uid', 'gid', 'rdev', 'size', 'blksize', 'blocks', 'atimeMs', 'mtimeMs', 'ctimeMs', 'birthtimeMs'] as const) {
      expect(typeof stats[key], key).toBe('number')
    }
    for (const key of ['atime', 'mtime', 'ctime', 'birthtime'] as const) {
      expect(stats[key], key).toBeInstanceOf(Date)
      expect(stats[key].getTime()).toBe(file.mtimeMs)
    }
    expect(stats.isBlockDevice()).toBe(false)
    expect(stats.isSocket()).toBe(false)
  })

  it('derives ino from the path: stable per path, different across paths, a safe integer', () => {
    const one = toNodeStats(file, '/a/b.txt').ino
    expect(toNodeStats({ ...file, size: 1 }, '/a/b.txt').ino).toBe(one)
    expect(toNodeStats(file, '/a/c.txt').ino).not.toBe(one)
    expect(Number.isSafeInteger(one)).toBe(true)
    expect(one).toBeGreaterThan(0)
  })

  it('reports a regular file or a directory in mode, and whole blocks', () => {
    expect(toNodeStats(file).mode & 0o170000).toBe(0o100000)
    expect(toNodeStats({ size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }).mode & 0o170000).toBe(0o040000)
    expect(toNodeStats(file).blocks).toBe(16)
  })

  it("reads as a file and a folder made under Node's usual umask read, owned by the user process.getuid() answers", () => {
    expect(toNodeStats(file).mode & 0o777).toBe(0o644)
    expect(toNodeStats(file).uid).toBe(1000)
    expect(toNodeStats(file).gid).toBe(1000)
    expect(toNodeStats({ size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }).mode & 0o777).toBe(0o755)
  })

  it('has the shape the etag package checks', () => {
    const stats = toNodeStats(file, '/a')
    expect(typeof stats === 'object' && stats.ctime instanceof Date && typeof stats.ino === 'number').toBe(true)
  })
})

// The classes themselves, held to Node 24's own `fs.Stats` and `fs.Dirent` (node:fs, which no shim module sees here).

/** Node's `fs.Stats`, whose constructor the typings hide. */
const NodeStatsClass = nodeFs.Stats as unknown as StatsConstructor
/** Node's `fs.Dirent`, whose constructor the typings give no arguments. */
const NodeDirentClass = nodeFs.Dirent as unknown as new (name: string, type: number, path: string) => nodeFs.Dirent

/** The 14 numbers `new Stats(...)` takes, in Node's order. */
const FIELDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1_700_000_000_123.5, 1_700_000_000_456, 1_700_000_000_789, 1_700_000_001_000] as const

/** What a value is, without its identity: the descriptor of every own property, functions by name. */
function shapeOf (object: object): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Reflect.ownKeys(object)) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key)!
    const value = descriptor.value
    out[String(key)] = {
      kind: 'get' in descriptor ? ['accessor', typeof descriptor.get, typeof descriptor.set] : typeof value === 'function' ? ['function', value.name, value.length] : ['data', value instanceof Date ? value.getTime() : value],
      writable: descriptor.writable,
      enumerable: descriptor.enumerable,
      configurable: descriptor.configurable
    }
  }
  return out
}

describe('fs.Stats beside Node\'s', () => {
  // The comparisons build Node's own deprecated `Stats` too: keep its warning, and ours, off the log.
  let noDeprecation: boolean | undefined
  beforeEach(() => { noDeprecation = process.noDeprecation; process.noDeprecation = true })
  afterEach(() => { process.noDeprecation = noDeprecation as boolean })

  it('is the same function: length, name, prototype chain and the accessors of its prototype', async () => {
    const { FsStats } = await import('../stats.js')
    expect(FsStats.length).toBe(nodeFs.Stats.length)
    expect(FsStats.name).toBe(nodeFs.Stats.name)
    expect(shapeOf(FsStats.prototype)).toEqual(shapeOf(nodeFs.Stats.prototype))
    const base = Object.getPrototypeOf(FsStats.prototype)
    const nodeBase = Object.getPrototypeOf(nodeFs.Stats.prototype)
    expect(shapeOf(base)).toEqual(shapeOf(nodeBase))
    expect(Object.getPrototypeOf(base)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(FsStats).name).toBe(Object.getPrototypeOf(nodeFs.Stats).name)
    expect(Object.getPrototypeOf(Object.getPrototypeOf(FsStats)).name).toBe(Object.getPrototypeOf(Object.getPrototypeOf(nodeFs.Stats)).name)
  })

  it('stores the 14 arguments as own enumerable fields in Node\'s order and nothing else', async () => {
    const { FsStats } = await import('../stats.js')
    const ours = new FsStats(...FIELDS)
    const theirs = new NodeStatsClass(...FIELDS)
    expect(shapeOf(ours)).toEqual(shapeOf(theirs))
    expect(Object.keys(ours)).toEqual(Object.keys(theirs))
    expect(JSON.stringify(ours)).toBe(JSON.stringify(theirs))
    expect(shapeOf(new FsStats())).toEqual(shapeOf(new NodeStatsClass()))
  })

  it('makes each date on first read from its millisecond field, rounded, then keeps it as an own value that does not enumerate', async () => {
    const { FsStats } = await import('../stats.js')
    const times = [1.5, 2.5, -1.5, 1e20, undefined, '12', null, Number.NaN, -0.5, 1_700_000_000_123.4] as unknown as number[]
    for (const ms of times) {
      const ours = new FsStats(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ms, ms, ms, ms)
      const theirs = new NodeStatsClass(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ms, ms, ms, ms)
      expect(Object.getOwnPropertyDescriptor(ours, 'atime')).toBeUndefined()
      expect([ours.atime.getTime(), ours.mtime.getTime(), ours.ctime.getTime(), ours.birthtime.getTime()]).toEqual([theirs.atime.getTime(), theirs.mtime.getTime(), theirs.ctime.getTime(), theirs.birthtime.getTime()])
      expect(shapeOf(ours)).toEqual(shapeOf(theirs))
      expect(ours.atime).toBe(ours.atime)
    }
    // A date read after the millisecond field changed is built from the new one; one already read stays.
    const late = new FsStats(...FIELDS) as { atimeMs: number, atime: Date }
    late.atimeMs = 99_999
    expect(late.atime.getTime()).toBe(99_999)
    late.atimeMs = 5
    expect(late.atime.getTime()).toBe(99_999)
  })

  it('takes a date set by assignment as an own writable value, and a getter run on a plain object makes a plain property', async () => {
    const { FsStats } = await import('../stats.js')
    const ours = new FsStats(...FIELDS) as { mtime: unknown }
    const theirs = new NodeStatsClass(...FIELDS) as unknown as { mtime: unknown }
    ours.mtime = 'later'
    theirs.mtime = 'later'
    expect(shapeOf(ours)).toEqual(shapeOf(theirs))
    const read = (stats: object): unknown => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(stats), 'ctime')!.get!.call({ ctimeMs: 5 })
    expect(read(new FsStats(...FIELDS))).toEqual(read(new NodeStatsClass(...FIELDS)))
    const plain = { ctimeMs: 7 }
    Object.getOwnPropertyDescriptor(FsStats.prototype, 'ctime')!.get!.call(plain)
    const plainNode = { ctimeMs: 7 }
    Object.getOwnPropertyDescriptor(nodeFs.Stats.prototype, 'ctime')!.get!.call(plainNode)
    expect(shapeOf(plain)).toEqual(shapeOf(plainNode))
  })

  // Node on Windows has no block device type to tell; the shim tells the types Node on Linux does.
  it.skipIf(!HOST_IS_LINUX)('tells each kind of file by the type bits of mode, as Node does, and a mode that is no number is nothing', async () => {
    const { FsStats } = await import('../stats.js')
    const kinds = ['isFile', 'isDirectory', 'isSymbolicLink', 'isBlockDevice', 'isCharacterDevice', 'isFIFO', 'isSocket'] as const
    for (const mode of [0o100000, 0o040000, 0o120000, 0o060000, 0o020000, 0o010000, 0o140000, 0o100644, 0, 0o170000, 'x', undefined]) {
      const ours = new FsStats(0, mode as number)
      const theirs = new NodeStatsClass(0, mode as number)
      expect(kinds.map((kind) => ours[kind]()), String(mode)).toEqual(kinds.map((kind) => theirs[kind]()))
    }
  })

  it('is an instanceof itself for what a subclass, a borrowed constructor and a stat make, and refuses a bare call as Node does', async () => {
    const { FsStats, toNodeStats } = await import('../stats.js')
    const FromNode = nodeFs.Stats as unknown as new (...args: number[]) => object
    class Sub extends FsStats {}
    expect(new Sub(...FIELDS)).toBeInstanceOf(FsStats)
    expect(new Sub(...FIELDS)).toBeInstanceOf(Sub)
    expect(new FsStats(...FIELDS).constructor.name).toBe(new FromNode(...FIELDS).constructor.name)
    expect(toNodeStats({ size: 1, isFile: true, isDirectory: false, mtimeMs: 1 })).toBeInstanceOf(FsStats)
    expect(toNodeStats({ size: 1, isFile: true, isDirectory: false, mtimeMs: 1 }).constructor.name).toBe('Stats')
    const borrowed = {}
    ;(FsStats as unknown as (this: object, ...args: number[]) => void).call(borrowed, ...FIELDS)
    const borrowedNode = {}
    ;(nodeFs.Stats as unknown as (this: object, ...args: number[]) => void).call(borrowedNode, ...FIELDS)
    expect(shapeOf(borrowed)).toEqual(shapeOf(borrowedNode))
    // A bare call, with no `this`: through a local, since a call through `nodeFs.Stats` would hand it the module.
    const bare = FsStats as unknown as (...args: number[]) => void
    const bareNode = nodeFs.Stats as unknown as (...args: number[]) => void
    expect(() => { bare(...FIELDS) }).toThrow(TypeError)
    expect(() => { bareNode(...FIELDS) }).toThrow(TypeError)
  })

  it('warns once that the constructor is deprecated, as Node does, and a stat never warns', async () => {
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    process.noDeprecation = false
    try {
      vi.resetModules()
      const { FsStats, toNodeStats } = await import('../stats.js')
      toNodeStats({ size: 1, isFile: true, isDirectory: false, mtimeMs: 1 })
      expect(warning).not.toHaveBeenCalled()
      new FsStats(...FIELDS)
      new FsStats(...FIELDS)
      expect(warning.mock.calls).toEqual([['fs.Stats constructor is deprecated.', 'DeprecationWarning', 'DEP0180']])
    } finally {
      warning.mockRestore()
    }
  })

  it('says nothing under process.noDeprecation', async () => {
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    try {
      vi.resetModules()
      const { FsStats } = await import('../stats.js')
      new FsStats(...FIELDS)
      expect(warning).not.toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })
})

describe('BigIntStats beside Node\'s', () => {
  const NodeBigInt = nodeFs.statSync('.', { bigint: true }).constructor as new (...args: bigint[]) => nodeFs.BigIntStats
  const NS = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n, 1_700_000_000_123_456_789n, 1_700_000_000_456_000_000n, 1_700_000_000_789_000_000n, 1_700_000_001_000_000_000n] as const

  it('answers a Stats as Node answers the same numbers: every number a bigint, the times in nanoseconds, the milliseconds cut from them', async () => {
    const { toBigIntStats, toNodeStats } = await import('../stats.js')
    const stats = toNodeStats({ size: 5000, isFile: true, isDirectory: false, mtimeMs: 1_700_000_000_123.25 }, '/a/b.txt')
    const ours = toBigIntStats(stats)
    expect(Object.keys(ours)).toEqual(Object.keys(new NodeBigInt(...NS)))
    for (const key of Object.keys(ours) as Array<keyof typeof ours>) expect(typeof ours[key], key).toBe('bigint')
    expect(ours.size).toBe(5000n)
    expect(ours.mtimeNs).toBe(1_700_000_000_123_250_000n)
    expect(ours.mtimeMs).toBe(1_700_000_000_123n)
    expect(ours.mtime.getTime()).toBe(1_700_000_000_123)
    expect(ours.isFile()).toBe(true)
    expect(ours.isDirectory()).toBe(false)
  })

  it('is the class Node has: its prototype, its fields in order, its dates made from the milliseconds, and no instance of Stats', async () => {
    const { toBigIntStats, toNodeStats, FsStats } = await import('../stats.js')
    const ours = toBigIntStats(toNodeStats({ size: 1, isFile: true, isDirectory: false, mtimeMs: 1 })) as object
    const Ours = ours.constructor as new (...args: bigint[]) => { atimeMs: bigint, mtimeNs: bigint, mtime: Date, isFile: () => boolean }
    expect(Ours.name).toBe(NodeBigInt.name)
    expect(Ours.length).toBe(NodeBigInt.length)
    expect(shapeOf(Ours.prototype)).toEqual(shapeOf(NodeBigInt.prototype))
    expect(ours).not.toBeInstanceOf(FsStats)
    expect(Object.getPrototypeOf(Ours.prototype)).toBe(Object.getPrototypeOf(Object.getPrototypeOf(new FsStats())))
    const built = new Ours(...NS)
    const theirs = new NodeBigInt(...NS)
    expect(shapeOf(built)).toEqual(shapeOf(theirs))
    expect(built.mtime.getTime()).toBe(theirs.mtime.getTime())
    expect(shapeOf(built)).toEqual(shapeOf(theirs))
    // A negative time cuts toward zero, as BigInt division does.
    const early = new Ours(1n, 0o100000n, 1n, 0n, 0n, 0n, 1n, 1n, 1n, 1n, -1_500_000n, 0n, 0n, 0n)
    const earlyNode = new NodeBigInt(1n, 0o100000n, 1n, 0n, 0n, 0n, 1n, 1n, 1n, 1n, -1_500_000n, 0n, 0n, 0n)
    expect(early.atimeMs).toBe(earlyNode.atimeMs)
    expect(early.isFile()).toBe(earlyNode.isFile())
  })

  it('reads the option as Node does: only true asks, a string or a number asks for nothing, null is a TypeError', async () => {
    const { wantsBigInt } = await import('../stats.js')
    expect([true, false, 1, 'x', undefined, 5, {}].map((options) => wantsBigInt(typeof options === 'object' && options !== null ? options : { bigint: options }))).toEqual([true, false, false, false, false, false, false])
    expect(wantsBigInt(undefined)).toBe(false)
    expect(wantsBigInt('utf8')).toBe(false)
    expect(wantsBigInt(5)).toBe(false)
    expect(() => wantsBigInt(null)).toThrow(TypeError)
    expect(() => nodeFs.statSync('.', null as never)).toThrow(TypeError)
  })
})

describe('fs.Dirent beside Node\'s', () => {
  it('is Node 24\'s class: its constructor, its prototype and an entry of name, parentPath and a type under a symbol, with no path', async () => {
    const { Dirent } = await import('../stats.js')
    expect(Dirent.name).toBe(nodeFs.Dirent.name)
    expect(Dirent.length).toBe(nodeFs.Dirent.length)
    expect(shapeOf(Dirent.prototype)).toEqual(shapeOf(nodeFs.Dirent.prototype))
    const ours = new Dirent('a', 1, '/p')
    const theirs = new NodeDirentClass('a', 1, '/p')
    expect(shapeOf(ours)).toEqual(shapeOf(theirs))
    expect(Object.keys(ours)).toEqual(['name', 'parentPath'])
    expect('path' in ours).toBe(false)
    expect('path' in theirs).toBe(false)
    expect(() => (Dirent as unknown as (...args: unknown[]) => void)('a', 1, '/p')).toThrow(TypeError)
  })

  it('answers the seven questions for every type libuv numbers as Node does', async () => {
    const { Dirent } = await import('../stats.js')
    const questions = ['isFile', 'isDirectory', 'isSymbolicLink', 'isBlockDevice', 'isCharacterDevice', 'isFIFO', 'isSocket'] as const
    for (let type = 0; type <= 9; type++) {
      const ours = new Dirent('n', type, '/p')
      const theirs = new NodeDirentClass('n', type, '/p')
      expect(questions.map((question) => ours[question]()), `type ${String(type)}`).toEqual(questions.map((question) => theirs[question]()))
    }
  })

  it('is made from a stat and a link flag as readdir makes it: a link first, then a folder, a file, and a vanished entry is none of them', async () => {
    const { direntOf, Dirent } = await import('../stats.js')
    const file = { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 }
    const folder = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
    const kinds = (entry: InstanceType<typeof Dirent>): boolean[] => [entry.isFile(), entry.isDirectory(), entry.isSymbolicLink()]
    expect(kinds(direntOf('f', '/p', file))).toEqual([true, false, false])
    expect(kinds(direntOf('d', '/p', folder))).toEqual([false, true, false])
    expect(kinds(direntOf('l', '/p', file, true))).toEqual([false, false, true])
    expect(kinds(direntOf('x', '/p', undefined))).toEqual([false, false, false])
    expect(direntOf('f', '/p', file)).toBeInstanceOf(Dirent)
    expect(direntOf('f', '/p', file).parentPath).toBe('/p')
  })
})
