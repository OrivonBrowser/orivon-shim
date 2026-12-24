// A path through a file is ENOTDIR, as on Linux, also on Windows, whose disk says "not found" of it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createEntryDiskFs, type EntryDisk } from '../../tests/support/entry-disk-fs.js'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const disks: EntryDisk[] = []

/** The disk as Windows words it: a path through a file is only missing. */
function asWindows<A extends unknown[], R> (run: (...args: A) => R): (...args: A) => R {
  const missing = (error: unknown): unknown => (error as { platformCode?: string }).platformCode === 'ENOTDIR'
    ? Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
    : error
  return (...args) => {
    try {
      const result = run(...args)
      return result instanceof Promise ? result.catch((error: unknown) => { throw missing(error) }) as R : result
    } catch (error) {
      throw missing(error)
    }
  }
}

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.unstubAllGlobals()
  vi.resetModules()
  await Promise.all(disks.splice(0).map(async (disk) => { await disk.cleanup() }))
})

describe.each(['Linux x86_64', 'Win32'])('a path through a file on %s', (platform) => {
  // A Windows disk says "not found" whatever the page says it runs on.
  it.skipIf(platform === 'Linux x86_64' && process.platform === 'win32')('is ENOTDIR for stat, lstat and access, and nothing for throwIfNoEntry', async () => {
    const disk = await createEntryDiskFs({ withSync: true })
    disks.push(disk)
    if (platform === 'Win32') {
      vi.stubGlobal('navigator', { platform })
      const { fs } = disk.orivon
      const twin = (disk.orivon as unknown as Record<symbol, { fs: { stat: (path: string) => unknown } }>)[SYNCHRONOUS]!.fs
      fs.stat = asWindows(fs.stat.bind(fs))
      twin.stat = asWindows(twin.stat)
    }
    ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
    const fs = await import('../fs.js')
    await writeFile(join(disk.root, 'file'), 'x')

    const expected = { code: 'ENOTDIR', message: "ENOTDIR: not a directory, stat 'file/deep/inside'" }
    await expect(fs.promises.stat('file/deep/inside')).rejects.toMatchObject(expected)
    expect(() => fs.statSync('file/deep/inside')).toThrow(expected.message)
    await expect(fs.promises.lstat('file/inside')).rejects.toMatchObject({ code: 'ENOTDIR' })
    await expect(fs.promises.access('file/inside')).rejects.toMatchObject({ code: 'ENOTDIR' })
    expect(fs.statSync('file/inside', { throwIfNoEntry: false })).toBeUndefined()
    await expect(fs.promises.stat('gone/inside')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
