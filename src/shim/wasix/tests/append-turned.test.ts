// A file opened to append that then writes at a position: the bytes go where they were put, or the call fails.

import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Fdflags, Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import { errnoOf } from '../kernel/vfs/errno.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { unlinkFile } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import type { Positioned } from '../kernel/vfs/positioned.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

const noCall = undefined as unknown as Call
const text = (value: string): Uint8Array => new TextEncoder().encode(value)

/** A file holding `abcdef`, opened to append and written to once through that. */
async function appending (): Promise<{ vfs: Vfs, file: Positioned }> {
  disk = await createRealDiskFs()
  await writeFile(join(disk.root, 'f'), 'abc')
  const vfs = new Vfs(disk.orivon.fs)
  const file = await openPath(vfs, noCall, { base: '/', path: 'f', follow: true, oflags: 0 as typeof Oflags.CREAT, rights: 2n | 64n, fdflags: Fdflags.APPEND }) as Positioned
  await file.write(undefined, text('def'))
  return { vfs, file }
}

const contents = async (file: Positioned): Promise<string> => new TextDecoder().decode(await file.readAt(0, 100))

describe('a file taken off append mode', () => {
  it('writes where it is told after its name is removed', async () => {
    const { vfs, file } = await appending()
    await unlinkFile(vfs, undefined, '/', 'f')
    file.flags = 0
    await file.writeAt(0, text('XY'))
    expect(await contents(file)).toBe('XYcdef')
    await file.release()
  })

  it('fails a write its handle could only have put at the end', async () => {
    const { file } = await appending()
    // Not by a program: nothing turned the handle before the name went.
    await rm(join(disk!.root, 'f'))
    file.flags = 0
    await expect(file.writeAt(0, text('XY'))).rejects.toMatchObject({ errno: errnoOf('ESTALE') })
    await expect((file as RegularFile).grow(10)).rejects.toMatchObject({ errno: errnoOf('ESTALE') })
    expect(await contents(file)).toBe('abcdef')
    await file.release()
  })
})
