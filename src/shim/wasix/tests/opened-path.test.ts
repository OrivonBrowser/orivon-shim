// What `/proc/self/fd/N` reads of an open file: its present name, as Linux answers it.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { Call } from '../kernel/types.js'
import { openedPath } from '../kernel/vfs/made/opened.js'
import { renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

const noCall = undefined as unknown as Call

describe('the path of an open file', () => {
  it('follows a rename of the file and of a folder above it, and says when the name is gone', async () => {
    disk = await createRealDiskFs()
    await mkdir(join(disk.root, 'd'))
    await writeFile(join(disk.root, 'd', 'part'), 'x')
    const vfs = new Vfs(disk.orivon.fs)
    const file = await openPath(vfs, noCall, { base: '/', path: 'd/part', follow: true, oflags: 0, rights: 2n, fdflags: 0 })
    const opened = openedPath(file) as string
    expect(opened.endsWith('/d/part')).toBe(true)
    const above = opened.slice(0, -'d/part'.length)
    await renamePath(vfs, undefined, '/', 'd/part', '/', 'd/whole')
    expect(openedPath(file)).toBe(`${above}d/whole`)
    await renamePath(vfs, undefined, '/', 'd', '/', 'e')
    expect(openedPath(file)).toBe(`${above}e/whole`)
    await unlinkFile(vfs, undefined, '/', 'e/whole')
    expect(openedPath(file)).toBe(`${above}e/whole (deleted)`)
    await file.release()
  })
})
