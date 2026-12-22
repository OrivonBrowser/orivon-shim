// `utimes`, `lutimes`, `futimes`, their Sync forms and `fs.promises.utimes` and `lutimes` against a real directory
// (tests/support/real-disk-fs.ts). Node's own `fs` (node:fs) sets the same times on a file of its own beside, so what a
// `stat` answers afterwards is held to Node's, to the microsecond libuv keeps; what differs (the times live in a table of
// this realm, not on the disk) is asserted as it is. Measured on Node 24 on Linux. The shim keeps times as Node on Linux
// does; Node on macOS and Windows keeps them as their disks do (other precision, other limits, birth times that move), so
// what is held to Node's own times runs on a Linux host.

import nodeFs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Coded = Error & { code?: string, syscall?: string, path?: string, errno?: number }

let disk: RealDiskFs | undefined
const nodeDirs: string[] = []

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  for (const dir of nodeDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The shim's fs over a fresh directory, with the Worker's synchronous channel over it, and a directory for Node's own fs. */
async function load (): Promise<{ fs: Fs, node: string }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } as Orivon
  const node = mkdtempSync(join(tmpdir(), 'orivon-times-'))
  nodeDirs.push(node)
  return { fs: await import('../fs.js'), node }
}

const ofCallback = async (call: (done: (error: Error | null) => void) => void): Promise<Error | null> => await new Promise((resolve) => { call(resolve) })

function failure (run: () => unknown): Coded | undefined {
  try { run() } catch (error) { return error as Coded }
  return undefined
}

async function rejection (run: () => Promise<unknown>): Promise<Coded | undefined> {
  try { await run() } catch (error) { return error as Coded }
  return undefined
}

/** The fields of an error a caller reads. */
const shown = (error: Coded | undefined): unknown => error === undefined ? undefined : { name: error.name, code: error.code, message: error.message, syscall: error.syscall, path: error.path }

interface Read { atimeMs: number, mtimeMs: number, ctimeMs: number, birthtimeMs: number }
const timesOf = (stats: Read): Pick<Read, 'atimeMs' | 'mtimeMs'> => ({ atimeMs: stats.atimeMs, mtimeMs: stats.mtimeMs })

const GIVEN: ReadonlyArray<readonly [string, unknown, unknown]> = [
  ['whole seconds', 1_700_000_000, 1_700_000_100],
  ['a fraction of a second', 1_700_000_000.123, 1_700_000_100.456],
  ['half and quarter seconds', 1.5, 2.25],
  ['less than a microsecond more', 1.9999995, 1_234_567_890.987_654_3],
  ['Dates', new Date(3500), new Date(-4500)],
  ['numeric strings', '10', '1.5'],
  ['a hexadecimal string', '0x10', ' 12 '],
  ['a number past 2^34', 1e10, 1e10 + 0.5]
]

describe('utimes, lutimes and their Sync forms set what Node sets', () => {
  it.skipIf(!HOST_IS_LINUX).each(GIVEN)('for %s, as callback, Sync and promise forms of utimes and lutimes alike', async (_what, atime, mtime) => {
    const { fs, node } = await load()
    fs.writeFileSync('f', 'abc')
    nodeFs.writeFileSync(join(node, 'f'), 'abc')
    nodeFs.utimesSync(join(node, 'f'), atime as number, mtime as number)
    const expected = timesOf(nodeFs.statSync(join(node, 'f')))
    const forms: Array<() => Promise<unknown> | unknown> = [
      async () => await ofCallback((done) => { fs.utimes('f', atime, mtime, done) }),
      () => { fs.utimesSync('f', atime, mtime) },
      async () => { await fs.promises.utimes('f', atime, mtime) },
      async () => await ofCallback((done) => { fs.lutimes('f', atime, mtime, done) }),
      () => { fs.lutimesSync('f', atime, mtime) },
      async () => { await fs.promises.lutimes('f', atime, mtime) }
    ]
    for (const form of forms) {
      // Each form starts from a file that was never given a time.
      fs.writeFileSync('f', 'abc')
      expect(await form()).toBeFalsy()
      expect(timesOf(fs.statSync('f')!)).toEqual(expected)
    }
  })

  it.skipIf(!HOST_IS_LINUX)('moves the change time to now and leaves the birth time where the file was, as Node does', async () => {
    const { fs, node } = await load()
    fs.writeFileSync('f', 'abc')
    nodeFs.writeFileSync(join(node, 'f'), 'abc')
    const before = fs.statSync('f')!
    fs.utimesSync('f', 5, 6)
    nodeFs.utimesSync(join(node, 'f'), 5, 6)
    const after = fs.statSync('f')!
    const real = nodeFs.statSync(join(node, 'f'))
    expect(after.atime.getTime()).toBe(5000)
    expect(after.mtime.getTime()).toBe(6000)
    expect(Math.abs(after.ctimeMs - Date.now())).toBeLessThan(5000)
    expect(Math.abs(real.ctimeMs - Date.now())).toBeLessThan(5000)
    expect(after.birthtimeMs).toBe(before.mtimeMs)
    expect(real.birthtimeMs).not.toBe(real.mtimeMs)
    expect(after.size).toBe(3)
  })

  it('reads a negative number as now and NaN, which a Date that is no time gives, as leave it as it is', async () => {
    const { fs, node } = await load()
    fs.writeFileSync('f', 'abc')
    nodeFs.writeFileSync(join(node, 'f'), 'abc')
    fs.utimesSync('f', 7, -1)
    nodeFs.utimesSync(join(node, 'f'), 7, -1)
    expect(fs.statSync('f')!.atimeMs).toBe(7000)
    expect(Math.abs(fs.statSync('f')!.mtimeMs - Date.now())).toBeLessThan(5000)
    fs.utimesSync('f', 8, 9)
    nodeFs.utimesSync(join(node, 'f'), 8, 9)
    fs.utimesSync('f', new Date(Number.NaN), 11)
    nodeFs.utimesSync(join(node, 'f'), new Date(Number.NaN), 11)
    expect(timesOf(fs.statSync('f')!)).toEqual(timesOf(nodeFs.statSync(join(node, 'f'))))
    expect(fs.statSync('f')!.atimeMs).toBe(8000)
    expect(fs.statSync('f')!.mtimeMs).toBe(11_000)
  })

  it('works on a folder, and every form of stat answers the times', async () => {
    const { fs } = await load()
    fs.mkdirSync('d')
    fs.writeFileSync('d/x', '1')
    fs.utimesSync('d', 30, 40)
    const fd = fs.openSync('d/x', 'r')
    expect(timesOf(fs.statSync('d')!)).toEqual({ atimeMs: 30_000, mtimeMs: 40_000 })
    expect(timesOf(fs.lstatSync('d')!)).toEqual({ atimeMs: 30_000, mtimeMs: 40_000 })
    expect(timesOf(await fs.promises.stat('d'))).toEqual({ atimeMs: 30_000, mtimeMs: 40_000 })
    expect(timesOf(await fs.promises.lstat('d'))).toEqual({ atimeMs: 30_000, mtimeMs: 40_000 })
    fs.futimesSync(fd, 50, 60)
    expect(timesOf(fs.fstatSync(fd))).toEqual({ atimeMs: 50_000, mtimeMs: 60_000 })
    expect(timesOf(fs.statSync('d/x')!)).toEqual({ atimeMs: 50_000, mtimeMs: 60_000 })
    expect(timesOf(fs.statSync('d')!)).toEqual({ atimeMs: 30_000, mtimeMs: 40_000 })
    fs.closeSync(fd)
  })

  it('answers with the times as bigints and nanoseconds when asked', async () => {
    const { fs } = await load()
    fs.writeFileSync('f', 'abc')
    fs.utimesSync('f', 1.5, 2.25)
    const big = fs.statSync('f', { bigint: true })!
    expect([big.atimeMs, big.mtimeMs, big.atimeNs, big.mtimeNs]).toEqual([1500n, 2250n, 1_500_000_000n, 2_250_000_000n])
  })
})

describe('the times last while the file is what it was', () => {
  it('stop at a write, as they do in Node, and a file made again at the same path starts afresh', async () => {
    const { fs, node } = await load()
    fs.writeFileSync('f', 'abc')
    nodeFs.writeFileSync(join(node, 'f'), 'abc')
    fs.utimesSync('f', 5, 6)
    nodeFs.utimesSync(join(node, 'f'), 5, 6)
    fs.writeFileSync('f', 'abcdef')
    nodeFs.writeFileSync(join(node, 'f'), 'abcdef')
    for (const stats of [fs.statSync('f')!, nodeFs.statSync(join(node, 'f'))]) {
      expect(stats.mtimeMs).toBeGreaterThan(1_000_000_000_000)
      expect(stats.size).toBe(6)
    }
    fs.utimesSync('f', 5, 6)
    await fs.promises.appendFile('f', 'x')
    expect(fs.statSync('f')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
  })

  it('stop when the file is removed, whichever call removes it, and stay when another file is written beside it', async () => {
    const { fs } = await load()
    fs.writeFileSync('a', '1')
    fs.writeFileSync('b', '2')
    for (const remove of [
      () => { fs.unlinkSync('a') },
      () => { fs.rmSync('a') },
      async () => { await fs.promises.unlink('a') },
      async () => { await fs.promises.rm('a') },
      async () => await ofCallback((done) => { fs.unlink('a', done) }),
      async () => await ofCallback((done) => { fs.rm('a', done) })
    ]) {
      fs.writeFileSync('a', '1')
      fs.utimesSync('a', 5, 6)
      fs.utimesSync('b', 7, 8)
      await remove()
      fs.writeFileSync('a', '1')
      expect(fs.statSync('a')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
      expect(timesOf(fs.statSync('b')!)).toEqual({ atimeMs: 7000, mtimeMs: 8000 })
    }
  })

  it('stop with the folder that held the file, by rm, rmdir and rmdir with recursive', async () => {
    const { fs } = await load()
    const remove: Array<() => unknown> = [
      () => { fs.rmSync('d', { recursive: true }) },
      () => { fs.rmdirSync('d', { recursive: true }) },
      async () => { await fs.promises.rm('d', { recursive: true }) },
      () => { fs.unlinkSync('d/e/x'); fs.rmdirSync('d/e'); fs.rmdirSync('d') }
    ]
    for (const run of remove) {
      fs.mkdirSync('d/e', { recursive: true })
      fs.writeFileSync('d/e/x', '1')
      fs.utimesSync('d/e/x', 5, 6)
      fs.utimesSync('d/e', 7, 8)
      fs.utimesSync('d', 9, 10)
      await run()
      fs.mkdirSync('d/e', { recursive: true })
      fs.writeFileSync('d/e/x', '1')
      for (const path of ['d/e/x', 'd/e', 'd']) expect(fs.statSync(path)!.mtimeMs, path).toBeGreaterThan(1_000_000_000_000)
      fs.rmSync('d', { recursive: true })
    }
  })

  it('go with the file to its new name, with the change time moved to the rename, and are gone from the old one', async () => {
    const { fs, node } = await load()
    fs.writeFileSync('f', 'abc')
    nodeFs.writeFileSync(join(node, 'f'), 'abc')
    fs.utimesSync('f', 5, 6)
    nodeFs.utimesSync(join(node, 'f'), 5, 6)
    await new Promise((resolve) => setTimeout(resolve, 30))
    const before = fs.statSync('f')!
    fs.renameSync('f', 'g')
    nodeFs.renameSync(join(node, 'f'), join(node, 'g'))
    expect(timesOf(fs.statSync('g')!)).toEqual(timesOf(nodeFs.statSync(join(node, 'g'))))
    expect(fs.statSync('g')!.ctimeMs).toBeGreaterThan(before.ctimeMs)
    expect(() => fs.statSync('f')).toThrow(/ENOENT/)
    fs.writeFileSync('f', 'abc')
    expect(fs.statSync('f')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
    await fs.promises.rename('g', 'h')
    expect(timesOf(fs.statSync('h')!)).toEqual({ atimeMs: 5000, mtimeMs: 6000 })
    await ofCallback((done) => { fs.rename('h', 'i', done) })
    expect(timesOf(fs.statSync('i')!)).toEqual({ atimeMs: 5000, mtimeMs: 6000 })
  })

  it('go with a folder to its new name, the files inside as well', async () => {
    const { fs } = await load()
    fs.mkdirSync('d/e', { recursive: true })
    fs.writeFileSync('d/e/x', '1')
    fs.utimesSync('d/e/x', 5, 6)
    fs.utimesSync('d', 7, 8)
    fs.mkdirSync('other')
    fs.writeFileSync('other/y', '2')
    fs.utimesSync('other/y', 11, 12)
    fs.renameSync('d', 'moved')
    expect(timesOf(fs.statSync('moved/e/x')!)).toEqual({ atimeMs: 5000, mtimeMs: 6000 })
    expect(timesOf(fs.statSync('moved')!)).toEqual({ atimeMs: 7000, mtimeMs: 8000 })
    fs.rmSync('other', { recursive: true })
    fs.mkdirSync('other')
    fs.writeFileSync('other/y', '2')
    expect(fs.statSync('other/y')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
    fs.renameSync('moved', 'other2')
    fs.rmSync('other', { recursive: true })
    fs.renameSync('other2', 'other')
    expect(timesOf(fs.statSync('other/e/x')!)).toEqual({ atimeMs: 5000, mtimeMs: 6000 })
  })

  // The disk under these tests is the host's: POSIX's rename replaces an empty folder, Windows refuses with EPERM.
  it.skipIf(process.platform === 'win32')('a folder that arrives over a folder with times takes none of them', async () => {
    const { fs } = await load()
    fs.mkdirSync('held')
    fs.utimesSync('held', 21, 22)
    fs.mkdirSync('arrives')
    fs.renameSync('arrives', 'held')
    expect(fs.statSync('held')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
  })
})

describe('lutimes and links the shim keeps', () => {
  it('lutimes sets the link\'s own times and utimes, which follows it, the file\'s', async () => {
    const { fs } = await load()
    fs.writeFileSync('f', 'abc')
    fs.symlinkSync('f', 'l')
    fs.lutimesSync('l', 70, 80)
    expect(timesOf(fs.lstatSync('l')!)).toEqual({ atimeMs: 70_000, mtimeMs: 80_000 })
    expect(fs.lstatSync('l')!.isSymbolicLink()).toBe(true)
    expect(fs.statSync('f')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
    expect(fs.statSync('l')!.mtimeMs).toBeGreaterThan(1_000_000_000_000)
    fs.utimesSync('l', 50, 60)
    expect(timesOf(fs.statSync('f')!)).toEqual({ atimeMs: 50_000, mtimeMs: 60_000 })
    expect(timesOf(fs.statSync('l')!)).toEqual({ atimeMs: 50_000, mtimeMs: 60_000 })
    expect(timesOf(fs.lstatSync('l')!)).toEqual({ atimeMs: 70_000, mtimeMs: 80_000 })
    await fs.promises.lutimes('l', 90, 100)
    expect(timesOf(await fs.promises.lstat('l'))).toEqual({ atimeMs: 90_000, mtimeMs: 100_000 })
    expect(timesOf(await fs.promises.stat('f'))).toEqual({ atimeMs: 50_000, mtimeMs: 60_000 })
  })

  it('a link that leads nowhere has times of its own, and utimes of it fails ENOENT, as in Node', async () => {
    const { fs, node } = await load()
    fs.symlinkSync('missing', 'dangling')
    nodeFs.symlinkSync('missing', join(node, 'dangling'))
    fs.lutimesSync('dangling', 1, 2)
    expect(timesOf(fs.lstatSync('dangling')!)).toEqual({ atimeMs: 1000, mtimeMs: 2000 })
    expect(shown(failure(() => { fs.utimesSync('dangling', 1, 1) }))).toEqual({ name: 'Error', code: 'ENOENT', message: "ENOENT: no such file or directory, utime 'dangling'", syscall: 'utime', path: 'dangling' })
    expect(shown(failure(() => { nodeFs.utimesSync(join(node, 'dangling'), 1, 1) }))).toMatchObject({ code: 'ENOENT', syscall: 'utime' })
  })
})

describe('futimes', () => {
  it('sets the times of the file a descriptor of open or fs.promises.open holds', async () => {
    const { fs } = await load()
    fs.writeFileSync('f', 'abc')
    const fd = await new Promise<number>((resolve, reject) => { fs.open('f', 'r+', (error, descriptor) => { if (error !== null) reject(error); else resolve(descriptor as number) }) })
    expect(await ofCallback((done) => { fs.futimes(fd, 110, 120, done) })).toBeNull()
    expect(timesOf(fs.statSync('f')!)).toEqual({ atimeMs: 110_000, mtimeMs: 120_000 })
    const stat = await new Promise<{ mtimeMs: number }>((resolve) => { fs.fstat(fd, (_error, result) => { resolve(result as { mtimeMs: number }) }) })
    expect(stat.mtimeMs).toBe(120_000)
    const handle = await fs.promises.open('f', 'r')
    expect(timesOf(await handle.stat())).toEqual({ atimeMs: 110_000, mtimeMs: 120_000 })
    await handle.close()
  })

  it('futimesSync does the same for a descriptor of openSync, and for one that fs.open made', async () => {
    const { fs } = await load()
    fs.writeFileSync('f', 'abc')
    const fd = fs.openSync('f', 'r')
    expect(fs.futimesSync(fd, 110, 120)).toBeUndefined()
    expect(timesOf(fs.fstatSync(fd))).toEqual({ atimeMs: 110_000, mtimeMs: 120_000 })
    const asynchronous = await new Promise<number>((resolve, reject) => { fs.open('f', 'r', (error, descriptor) => { if (error !== null) reject(error); else resolve(descriptor as number) }) })
    expect(fs.futimesSync(asynchronous, 130, 140)).toBeUndefined()
    expect(timesOf(fs.fstatSync(fd))).toEqual({ atimeMs: 130_000, mtimeMs: 140_000 })
    fs.closeSync(asynchronous)
    expect(shown(failure(() => { fs.futimesSync(999, 1, 1) }))).toMatchObject({ name: 'Error', code: 'EBADF', message: 'EBADF: bad file descriptor, futime', syscall: 'futime' })
    fs.closeSync(fd)
    expect(failure(() => { fs.futimesSync(fd, 1, 1) })?.code).toBe('EBADF')
  })

  it('fails EBADF through the callback for a descriptor that is not open, as Node does', async () => {
    const { fs, node } = await load()
    const ours = await ofCallback((done) => { fs.futimes(999, 1, 1, done) }) as Coded
    const theirs = await ofCallback((done) => { nodeFs.futimes(999, 1, 1, done) }) as Coded
    expect({ code: ours.code, syscall: ours.syscall, path: ours.path }).toEqual({ code: theirs.code, syscall: theirs.syscall, path: theirs.path })
    expect(ours.message).toBe(theirs.message)
    void node
  })
})

describe('the arguments are checked as Node checks them, and in its order', () => {
  it('utimes and lutimes: the callback, then the path, then each time, named `time`', async () => {
    const { fs } = await load()
    fs.writeFileSync('f', 'abc')
    for (const name of ['utimes', 'lutimes'] as const) {
      const call = (fs[name] as unknown as (...args: unknown[]) => void).bind(fs)
      const real = (nodeFs[name] as unknown as (...args: unknown[]) => void).bind(nodeFs)
      for (const args of [[5, 'x', 1], ['f', 'x', 1], ['f', 1, 1, 'not a function'], [5, 'x', 1, () => {}], ['f', 'x', 1, () => {}], ['f', 1, null, () => {}], ['f', {}, 1, () => {}], ['f', undefined, 1, () => {}]]) {
        const ours = failure(() => { call(...args) })
        const theirs = failure(() => { real(...args) })
        expect({ name: ours?.name, code: ours?.code }, `${name} ${JSON.stringify(args)}`).toEqual({ name: theirs?.name, code: theirs?.code })
        if (theirs?.code === 'ERR_INVALID_ARG_TYPE' && !/"path"/.test(theirs.message)) expect(ours?.message).toBe(theirs.message)
      }
    }
  })

  it('utimesSync, lutimesSync and the promises: the path, then each time', async () => {
    const { fs } = await load()
    fs.writeFileSync('f', 'abc')
    const forms: Array<[(...args: unknown[]) => unknown, (...args: unknown[]) => unknown]> = [
      [fs.utimesSync as never, nodeFs.utimesSync as never],
      [fs.lutimesSync as never, nodeFs.lutimesSync as never]
    ]
    for (const [ours, theirs] of forms) {
      for (const args of [[5, 'x', 1], ['f', 'x', 1], ['f', 1, null], ['f', {}, 1], ['f'], ['f', true, 1], ['f', Number.NaN, 1], ['f', Number.POSITIVE_INFINITY, 1], ['f', 5n, 1]]) {
        const a = failure(() => { ours(...args) })
        const b = failure(() => { theirs(...args) })
        expect({ name: a?.name, code: a?.code }, JSON.stringify(args, (_key, value: unknown) => typeof value === 'bigint' ? `${String(value)}n` : value)).toEqual({ name: b?.name, code: b?.code })
        if (b?.code === 'ERR_INVALID_ARG_TYPE' && !/"path"/.test(b.message)) expect(a?.message).toBe(b.message)
      }
    }
    for (const name of ['utimes', 'lutimes'] as const) {
      const a = await rejection(async () => { await (fs.promises[name] as unknown as (...args: unknown[]) => Promise<void>)('f', 'x', 1) })
      const b = await rejection(async () => { await (nodeFs.promises[name] as unknown as (...args: unknown[]) => Promise<void>)('f', 'x', 1) })
      expect(shown(a)).toEqual(shown(b))
      expect((await rejection(async () => { await (fs.promises[name] as unknown as (...args: unknown[]) => Promise<void>)(5, 1, 1) }))?.code).toBe('ERR_INVALID_ARG_TYPE')
    }
  })

  it('futimes names its times `atime` and `mtime`, reads them before the callback and the callback before the descriptor', async () => {
    const { fs } = await load()
    const ours = fs.futimes as unknown as (...args: unknown[]) => void
    const theirs = nodeFs.futimes as unknown as (...args: unknown[]) => void
    for (const args of [[3, 'x', 1], [3, 1, 'x'], [3, 1, 1], ['3', 1, 1], ['3', 1, 1, () => {}], [-1, 1, 1, () => {}], [1.5, 1, 1, () => {}], [Number.NaN, 1, 1, () => {}], [2 ** 31, 1, 1, () => {}], ['3', 'x', 1, () => {}]]) {
      const a = failure(() => { ours.call(fs, ...args) })
      const b = failure(() => { theirs.call(nodeFs, ...args) })
      expect({ name: a?.name, code: a?.code, message: a?.message }, JSON.stringify(args)).toEqual({ name: b?.name, code: b?.code, message: b?.message })
    }
    const sync = fs.futimesSync as unknown as (...args: unknown[]) => void
    const realSync = nodeFs.futimesSync as unknown as (...args: unknown[]) => void
    for (const args of [[3, 'x', 1], ['3', 1, 1], [-1, 1, 1], [1.5, 1, 1], ['3', 'x', 1]]) {
      const a = failure(() => { sync(...args) })
      const b = failure(() => { realSync(...args) })
      expect({ name: a?.name, code: a?.code, message: a?.message }, JSON.stringify(args)).toEqual({ name: b?.name, code: b?.code, message: b?.message })
    }
  })

  it('a path that does not exist is ENOENT naming the call Node names, utime or lutime, for every form', async () => {
    const { fs, node } = await load()
    const missing = join(node, 'nope')
    const expected = (syscall: string, path: string): unknown => ({ name: 'Error', code: 'ENOENT', message: `ENOENT: no such file or directory, ${syscall} '${path}'`, syscall, path })
    expect(shown(failure(() => { fs.utimesSync('nope', 1, 1) }))).toEqual(expected('utime', 'nope'))
    expect(shown(failure(() => { fs.lutimesSync('nope', 1, 1) }))).toEqual(expected('lutime', 'nope'))
    expect(shown(await ofCallback((done) => { fs.utimes('nope', 1, 1, done) }) as Coded)).toEqual(expected('utime', 'nope'))
    expect(shown(await ofCallback((done) => { fs.lutimes('nope', 1, 1, done) }) as Coded)).toEqual(expected('lutime', 'nope'))
    expect(shown(await rejection(async () => { await fs.promises.utimes('nope', 1, 1) }))).toEqual(expected('utime', 'nope'))
    expect(shown(await rejection(async () => { await fs.promises.lutimes('nope', 1, 1) }))).toEqual(expected('lutime', 'nope'))
    expect(shown(failure(() => { nodeFs.utimesSync(missing, 1, 1) }))).toMatchObject({ code: 'ENOENT', syscall: 'utime' })
  })

  it.skipIf(!HOST_IS_LINUX)('a time the host cannot hold is EINVAL after the file is found, and a missing file is ENOENT first', async () => {
    const { fs, node } = await load()
    fs.writeFileSync('f', 'abc')
    nodeFs.writeFileSync(join(node, 'f'), 'abc')
    for (const seconds of [1e20, 2 ** 63]) {
      const theirs = failure(() => { nodeFs.utimesSync(join(node, 'f'), seconds, 1) })
      const ours = failure(() => { fs.utimesSync('f', seconds, 1) })
      expect(theirs?.code).toBe('EINVAL')
      expect(shown(ours), String(seconds)).toEqual({ name: 'Error', code: 'EINVAL', message: "EINVAL: invalid argument, utime 'f'", syscall: 'utime', path: 'f' })
    }
    expect(failure(() => { fs.utimesSync('f', 2 ** 63 - 1024, 1) })).toBeUndefined()
    expect(failure(() => { nodeFs.utimesSync(join(node, 'f'), 2 ** 63 - 1024, 1) })).toBeUndefined()
    expect(failure(() => { fs.utimesSync('nope', 1e20, 1) })?.code).toBe('ENOENT')
  })
})

describe('the times of a picked path', () => {
  it('are kept for the asynchronous calls, and the synchronous ones meet ENOSYS as every call on a pick does', async () => {
    const { fs } = await load()
    const { registerPickedFile } = await import('../../../shim-electron/picked-paths.js')
    const { createFakeFileHandle } = await import('../../tests/support/fake-file-handle.js')
    const file = registerPickedFile(createFakeFileHandle(new TextEncoder().encode('x')).handle, 'a.txt')
    await fs.promises.utimes(file, 5, 6)
    expect(timesOf(await fs.promises.stat(file))).toEqual({ atimeMs: 5000, mtimeMs: 6000 })
    expect(failure(() => { fs.utimesSync(file, 1, 1) })?.code).toBe('ENOSYS')
    expect(failure(() => { fs.lutimesSync(file, 1, 1) })?.code).toBe('ENOSYS')
  })
})

describe('the table of times', () => {
  it('holds what a stat needs and nothing else: a host that reports another size or modification time forgets the times', async () => {
    const { keepTimes, keptTimes, dropTimesUnder, moveTimes } = await import('../times.js')
    const host = { size: 3, isFile: true, isDirectory: false, mtimeMs: 1000 }
    keepTimes('a/b', host, 5, 6, 'utime')
    expect(keptTimes('a/b', host)).toMatchObject({ atimeMs: 5000, mtimeMs: 6000, birthtimeMs: 1000 })
    expect(keptTimes('./a/b/', host)).toMatchObject({ atimeMs: 5000 })
    // Written since: the times are the host's again and the birth time stays.
    expect(keptTimes('a/b', { ...host, size: 4 })).toMatchObject({ atimeMs: 1000, mtimeMs: 1000, birthtimeMs: 1000 })
    expect(keptTimes('a/b', host)).toMatchObject({ atimeMs: 1000, mtimeMs: 1000 })
    keepTimes('a/b', host, 5, 6, 'utime')
    expect(keptTimes('a/b', { ...host, mtimeMs: 1001 })).toMatchObject({ atimeMs: 1001, mtimeMs: 1001, birthtimeMs: 1000 })
    keepTimes('a/b', host, 5, 6, 'utime')
    keepTimes('a/c', host, 7, 8, 'utime')
    moveTimes('a', 'z')
    expect(keptTimes('a/b', host)).toBeUndefined()
    expect(keptTimes('z/b', host)).toMatchObject({ atimeMs: 5000 })
    expect(keptTimes('z/c', host)).toMatchObject({ atimeMs: 7000 })
    dropTimesUnder('z/b')
    expect(keptTimes('z/b', host)).toBeUndefined()
    dropTimesUnder('z')
    expect(keptTimes('z/c', host)).toBeUndefined()
  })

  it('answers no time for a stat that names no path', async () => {
    const { keepTimes, keptTimes } = await import('../times.js')
    const host = { size: 3, isFile: true, isDirectory: false, mtimeMs: 1000 }
    keepTimes('', host, 5, 6, 'utime')
    expect(keptTimes('', host)).toBeUndefined()
  })

  it('holds every file it is told of: the store keeps them on disk, so none is dropped', async () => {
    const { keepTimes, keptTimes } = await import('../times.js')
    const host = { size: 3, isFile: true, isDirectory: false, mtimeMs: 1000 }
    for (let index = 0; index < 2000; index++) keepTimes(`many/${String(index)}`, host, 5, 6, 'utime')
    expect(keptTimes('many/0', host)).toMatchObject({ atimeMs: 5000 })
    expect(keptTimes('many/1999', host)).toMatchObject({ atimeMs: 5000 })
  })

  it.skipIf(!HOST_IS_LINUX)('reads a time in seconds as the host holds it: whole microseconds, as libuv cuts it', async () => {
    const { hostMilliseconds } = await import('../times.js')
    const real = (seconds: number): number => {
      const dir = mkdtempSync(join(tmpdir(), 'orivon-times-'))
      try {
        nodeFs.writeFileSync(join(dir, 'f'), 'x')
        nodeFs.utimesSync(join(dir, 'f'), seconds, seconds)
        return nodeFs.statSync(join(dir, 'f')).mtimeMs
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
    for (const seconds of [0, 1.5, 2.25, 1.9999995, 1_700_000_000.123, 1_234_567_890.987_654_3, 0.0000005, 0.0015, 12_345.678_901_234]) {
      expect(hostMilliseconds(seconds), String(seconds)).toBe(real(seconds))
    }
  })
})
