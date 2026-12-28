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

describe('a folder that only the shipped files make', () => {
  const missing = async (): Promise<never> => { throw Object.assign(new Error('ENOENT'), { code: 'notFound', platformCode: 'ENOENT' }) }

  it('opens for reading and says it is a folder, and is never written to or made a file', async () => {
    const open = vi.fn(missing)
    const fs = over({ open, stat: missing })
    expect(await (await fs.open('app', 'r')).stat()).toMatchObject({ isDirectory: true, isFile: false })
    for (const flags of ['r+', 'w', 'a'] as const) await expect(fs.open('app', flags)).rejects.toMatchObject({ platformCode: 'EISDIR' })
    await expect(fs.open('app', 'wx+')).rejects.toMatchObject({ code: 'exists' })
    expect(open).toHaveBeenCalledTimes(1)
    await expect(fs.open('other', 'r')).rejects.toMatchObject({ code: 'notFound' })
  })

  it('is the app\'s own where the app has made it', async () => {
    const handle = { stat: async () => ({ isDirectory: true, isFile: false, size: 4096, mtimeMs: 7 }) }
    expect(await over({ open: async () => handle }).open('app', 'r')).toBe(handle)
  })
})

describe('the time of a shipped file and of its folder', () => {
  it('is one, and the same at every start', async () => {
    const fs = over({ stat: async () => { throw Object.assign(new Error('ENOENT'), { code: 'notFound' }) } })
    expect((await fs.stat('app/main.js.data')).mtimeMs).toBe(Date.UTC(1980, 0, 1))
    expect((await fs.stat('app')).mtimeMs).toBe(Date.UTC(1980, 0, 1))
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
