// A folder with a link in it is moved out of the way and then deleted. A delete the browser refuses, or one a page
// closed over, leaves nothing behind for good.

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'
import { LINK_DIR, TRASH_NAME } from '../store-keys.js'

afterEach(unloadShim)

const left = async (root: string): Promise<string[]> => (await readdir(join(root, LINK_DIR))).filter((name) => name.startsWith(TRASH_NAME))

describe('what a removal moved out of the way', () => {
  it('is deleted behind the call where the synchronous delete was refused', async () => {
    const { fs, disk } = await loadShim('worker')
    const { rm } = disk.syncFs
    disk.syncFs.rm = (path, opts) => {
      if (opts?.recursive === true) throw Object.assign(new Error('this folder holds too many entries for a synchronous call'), { name: 'OrivonError', code: 'limit' })
      rm(path, opts)
    }
    fs.mkdirSync('d')
    fs.writeFileSync('d/file', 'x')
    fs.symlinkSync('file', 'd/link')
    fs.rmSync('d', { recursive: true })
    expect(fs.existsSync('d')).toBe(false)
    await vi.waitFor(async () => { expect(await left(disk.root)).toEqual([]) })
  })

  it('left by an earlier page is deleted when the store is next listed', async () => {
    const { fs, disk } = await loadShim()
    await fs.promises.mkdir(`d`)
    await fs.promises.symlink('d', 'link')
    await disk.orivon.fs.mkdir(`${LINK_DIR}/${TRASH_NAME}0123456789abcdef/inner`, { recursive: true })
    vi.resetModules()
    const again = await import('../fs.js')
    await again.promises.lstat('link')
    await vi.waitFor(async () => { expect(await left(disk.root)).toEqual([]) })
  })
})
