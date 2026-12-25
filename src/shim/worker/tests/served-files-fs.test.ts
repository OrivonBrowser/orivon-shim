// A program's folders with the site's shipped files in them, as a browser that says kinds and one that does not list them.

import { describe, expect, it, vi } from 'vitest'
import type { StoreFs } from '../../fs/link-store.js'
import { servedFilesFs } from '../served-files-fs.js'

const shipped = [{ path: 'app/main.js.data', bytes: new Uint8Array(3) }]
const over = (fs: object): StoreFs => servedFilesFs(fs as StoreFs, shipped, 'app')
const own = [{ name: 'notes.txt', isFile: true, isDirectory: false }]

describe('a listing that asks for kinds', () => {
  it('says them for the app\'s own entries and for the shipped ones', async () => {
    const readdir = vi.fn(async () => own)
    const fs = over({ readdir })
    expect(await fs.readdir('app', { kinds: true })).toEqual([...own, { name: 'main.js.data', isFile: true, isDirectory: false }])
    expect(await fs.readdir('.', { kinds: true })).toEqual([...own, { name: 'app', isFile: false, isDirectory: true }])
    expect(readdir).toHaveBeenCalledWith('app', { kinds: true })
  })

  it('is of names alone where it was not asked for', async () => {
    const readdir = vi.fn(async () => ['notes.txt'])
    expect(await over({ readdir }).readdir('app')).toEqual(['notes.txt', 'main.js.data'])
    expect(readdir).toHaveBeenCalledWith('app')
  })
})

describe('rmdir', () => {
  it('goes to the browser, but never for a shipped file, and is missing where the browser has none', async () => {
    const rmdir = vi.fn(async () => {})
    const fs = over({ rmdir }) as StoreFs & { rmdir: (path: string) => Promise<void> }
    await fs.rmdir('app/empty')
    expect(rmdir).toHaveBeenCalledWith('app/empty')
    await expect(fs.rmdir('app/main.js.data')).rejects.toMatchObject({ code: 'denied' })
    expect('rmdir' in over({})).toBe(false)
  })
})
