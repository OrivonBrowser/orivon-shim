// Dates and modes are shared between the disk and the shim's records: a browser with `utimes`, `chmod` and `stat().mode`
// holds what it takes, and the record keeps the rest (a time the disk does not report, a mode it refuses, a link's).
// The same calls on a browser without them answer the same stats.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, stat, writeFile } from 'node:fs/promises'
import { statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createEntryDiskFs, type EntryDisk } from '../../tests/support/entry-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

const disks: EntryDisk[] = []

/** A Windows disk has no permission bits to set or read. */
const NO_PERMISSION_BITS = process.platform === 'win32'

async function load (options: Parameters<typeof createEntryDiskFs>[0] = {}): Promise<{ disk: EntryDisk, fs: Fs }> {
  const disk = await createEntryDiskFs({ withSync: true, ...options })
  disks.push(disk)
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  return { disk, fs: await import('../fs.js') }
}

/** A later realm of the same app: what the first kept is read from the files. */
async function reload (disk: EntryDisk): Promise<Fs> {
  vi.resetModules()
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  return await import('../fs.js')
}

const onDisk = async (disk: EntryDisk, path: string): Promise<{ mode: number, mtimeMs: number }> => {
  const found = await stat(join(disk.root, path))
  return { mode: found.mode & 0o777, mtimeMs: found.mtimeMs }
}

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.unstubAllGlobals()
  vi.resetModules()
  await Promise.all(disks.splice(0).map(async (disk) => { await disk.cleanup() }))
})

const forms = [
  ['promise', {
    utimes: async (fs: Fs, path: string, atime: number, mtime: number) => { await fs.promises.utimes(path, atime, mtime) },
    chmod: async (fs: Fs, path: string, mode: number) => { await fs.promises.chmod(path, mode) },
    stat: async (fs: Fs, path: string) => (await fs.promises.stat(path))!
  }],
  ['synchronous', {
    utimes: async (fs: Fs, path: string, atime: number, mtime: number) => { fs.utimesSync(path, atime, mtime) },
    chmod: async (fs: Fs, path: string, mode: number) => { fs.chmodSync(path, mode) },
    stat: async (fs: Fs, path: string) => fs.statSync(path)!
  }],
  ['descriptor', {
    utimes: async (fs: Fs, path: string, atime: number, mtime: number) => {
      const handle = await fs.promises.open(path, 'r+')
      await handle.utimes(atime, mtime)
      await handle.close()
    },
    chmod: async (fs: Fs, path: string, mode: number) => {
      const handle = await fs.promises.open(path, 'r+')
      await handle.chmod(mode)
      await handle.close()
    },
    stat: async (fs: Fs, path: string) => (await fs.promises.stat(path))!
  }]
] as const

describe.each(forms)('dates and modes on the disk (%s)', (_name, call) => {
  it('gives the disk the modification date, keeps the access date, and forgets both at the next write', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'f'), 'x')
    await call.utimes(fs, 'f', 1000, 2000)
    expect((await onDisk(disk, 'f')).mtimeMs).toBe(2_000_000)
    const later = await reload(disk)
    const kept = await call.stat(later, 'f')
    expect([kept.atimeMs, kept.mtimeMs]).toStrictEqual([1_000_000, 2_000_000])
    utimesSync(join(disk.root, 'f'), 5000, 5000)
    const after = await call.stat(later, 'f')
    expect([after.atimeMs, after.mtimeMs]).toStrictEqual([5_000_000, 5_000_000])
  })

  it('keeps in the record a time the disk refuses', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'f'), 'x')
    await call.utimes(fs, 'f', 1000, 9e12)
    const found = await call.stat(await reload(disk), 'f')
    expect([found.atimeMs, found.mtimeMs]).toStrictEqual([1_000_000, 9e15])
    expect(disk.calls).toContain('utimes f')
  })

  it.skipIf(NO_PERMISSION_BITS)('gives the disk a mode it takes, keeps one it refuses, and lets a later one the disk takes win', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'f'), 'x')
    await call.chmod(fs, 'f', 0o700)
    expect((await onDisk(disk, 'f')).mode).toBe(0o700)
    expect((await call.stat(fs, 'f')).mode).toBe(0o100700)
    await call.chmod(await reload(disk), 'f', 0o444)
    const later = await reload(disk)
    expect((await call.stat(later, 'f')).mode).toBe(0o100444)
    await call.chmod(later, 'f', 0o640)
    expect((await call.stat(await reload(disk), 'f')).mode).toBe(0o100640)
    expect((await onDisk(disk, 'f')).mode).toBe(0o640)
  })

  it.skipIf(NO_PERMISSION_BITS)('keeps the special bits in the record and the permission bits on the disk', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'f'), 'x')
    await call.chmod(fs, 'f', 0o4755)
    expect((await onDisk(disk, 'f')).mode).toBe(0o755)
    expect((await call.stat(await reload(disk), 'f')).mode).toBe(0o104755)
  })

  it('keeps everything in the record where the browser has neither', async () => {
    const { disk, fs } = await load({ without: ['utimes', 'chmod', 'mode'] })
    await writeFile(join(disk.root, 'f'), 'x')
    const before = (await onDisk(disk, 'f'))
    await call.utimes(fs, 'f', 1000, 2000)
    await call.chmod(fs, 'f', 0o700)
    const found = await call.stat(await reload(disk), 'f')
    expect([found.atimeMs, found.mtimeMs, found.mode]).toStrictEqual([1_000_000, 2_000_000, 0o100700])
    expect(await onDisk(disk, 'f')).toStrictEqual(before)
    expect(disk.calls.filter((made) => /^(utimes|chmod) /.test(made))).toStrictEqual([])
  })
})

describe('what the disk says', () => {
  it.skipIf(NO_PERMISSION_BITS)('is the mode of a file another realm or program gave it, except on a system without permission bits', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'f'), 'x')
    await chmod(join(disk.root, 'f'), 0o600)
    expect(fs.statSync('f')!.mode).toBe(0o100600)
    expect(() => { fs.accessSync('f', fs.constants.X_OK) }).toThrow('EACCES')
    vi.stubGlobal('navigator', { platform: 'Win32' })
    expect(fs.statSync('f')!.mode).toBe(0o100644)
    fs.chmodSync('f', 0o666)
    expect((await reload(disk)).statSync('f')!.mode).toBe(0o100666)
  })

  it('is kept by copyFile over a file whose mode the disk holds', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'from'), 'x')
    await writeFile(join(disk.root, 'to'), 'y')
    await fs.promises.chmod('to', 0o600)
    await fs.promises.copyFile('from', 'to')
    expect(fs.statSync('to')!.mode).toBe(statSync(join(disk.root, 'from')).mode)
  })

  it('is never asked for a link\'s own dates', async () => {
    const { disk, fs } = await load()
    await writeFile(join(disk.root, 'f'), 'x')
    await fs.promises.symlink('f', 'l')
    await fs.promises.lutimes('l', 1000, 2000)
    expect(fs.lstatSync('l')!.mtimeMs).toBe(2_000_000)
    expect(disk.calls.filter((made) => made.startsWith('utimes'))).toStrictEqual([])
  })
})
