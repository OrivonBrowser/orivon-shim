// A full disk part way through a write: the write answers the bytes that are in the file, as Linux does, and the next one the error.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { FileHandle } from '../../../contracts/handles.js'
import type { StoreFs } from '../../fs/link-store.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined
let vfs: Vfs | undefined

afterEach(async () => {
  vfs?.release()
  await disk?.cleanup()
  disk = vfs = undefined
})

/** Files that hold `room` bytes: the host writes what fits, then refuses. */
async function full (room: number): Promise<{ vfs: Vfs, root: string }> {
  disk = await createRealDiskFs()
  const { fs } = disk.orivon
  const over: StoreFs = {
    ...fs,
    open: async (path, flags) => {
      const real = await fs.open(path, flags)
      return {
        ...real,
        write: async ({ position, data }) => {
          if (position >= room) throw Object.assign(new Error('no space'), { code: 'quota', platformCode: 'ENOSPC' })
          return await real.write({ position, data: data.subarray(0, room - position) })
        }
      } as FileHandle
    }
  }
  vfs = new Vfs(over)
  return { vfs, root: disk.root }
}

describe('a full disk in the middle of a write', () => {
  it('answers what is in the file, and fails the write after it', async () => {
    const { vfs, root } = await full(10_000)
    const file = await openPath(vfs, undefined as unknown as Call, { base: '/', path: 'f', follow: true, oflags: Oflags.CREAT, rights: 64n, fdflags: 0 }) as RegularFile
    const data = new Uint8Array(16_384).fill(7)
    expect(await file.write(undefined as unknown as Call, data)).toBe(10_000)
    await expect(file.write(undefined as unknown as Call, data.subarray(10_000))).rejects.toBeDefined()
    expect((await readFile(join(root, 'f'))).length).toBe(10_000)
  })
})
