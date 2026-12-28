// A path or a link's target longer than Linux takes is refused as there, before any of it is followed.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

describe('a path too long to follow', () => {
  it('is ENAMETOOLONG, and so is a link target that long, while long names within the limit are followed', async () => {
    disk = await createRealDiskFs()
    ;(globalThis as GlobalWithOrivon).orivon = disk.orivon as Orivon
    const fs = await import('../fs.js')
    await fs.promises.mkdir('folder')
    await fs.promises.writeFile('folder/file', 'x')
    await fs.promises.symlink('folder', 'link')
    const long = 'a/'.repeat(3000)
    await expect(fs.promises.symlink(long, 'other')).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
    await expect(fs.promises.stat(`link/${long}`)).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
    expect(await fs.promises.readFile(`link/${'./'.repeat(1000)}file`, 'utf8')).toBe('x')
  })
})
