// `rmdir` of a folder that holds only the entries of links whose files are already gone: it removes the folder only
// while it is empty, so a file saved while it is at work stays.

import { rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/** The shim's fs over a fresh folder whose browser has `rmdir`; `saved` runs once, after the next listing of `d`. */
async function load (): Promise<{ fs: typeof import('../fs.js'), made: RealDiskFs, saveAfterListing: () => void }> {
  const made = await createRealDiskFs()
  disk = made
  let armed = false
  const save = (path: unknown): void => {
    if (!armed || path !== 'd') return
    armed = false
    writeFileSync(join(made.root, 'd/saved'), 'kept')
  }
  const rmdir = (path: string): void => {
    try { rmdirSync(join(made.root, path)) } catch (error) {
      throw Object.assign(new Error('failed'), { code: 'invalid', platformCode: (error as NodeJS.ErrnoException).code })
    }
  }
  const fs = {
    ...made.orivon.fs,
    readdir: async (path: string) => { const names = await made.orivon.fs.readdir(path); save(path); return names },
    rmdir: async (path: string) => { rmdir(path) }
  }
  const twin = {
    ...made.syncFs,
    readdir: (path: string) => { const names = made.syncFs.readdir(path); save(path); return names },
    rmdir
  }
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, fs, [SYNCHRONOUS]: { fs: twin } } as unknown as Orivon
  return { fs: await import('../fs.js'), made, saveAfterListing: () => { armed = true } }
}

/** A folder whose one link's file another program has removed. */
async function emptied (): Promise<Awaited<ReturnType<typeof load>>> {
  const loaded = await load()
  await loaded.fs.promises.mkdir('d')
  await loaded.fs.promises.symlink('t', 'd/link')
  await loaded.made.orivon.fs.rm('d/link')
  return loaded
}

const code = async (run: () => unknown): Promise<string | undefined> => {
  try { await run(); return undefined } catch (error) { return (error as { code?: string }).code }
}

describe.each<[string, (fs: typeof import('../fs.js')) => unknown]>([
  ['rmdir', async (fs) => { await fs.promises.rmdir('d') }],
  ['rmdirSync', (fs) => { fs.rmdirSync('d') }]
])('%s of a folder with the entry of a link that is gone', (_name, remove) => {
  it('removes the empty folder and the entry', async () => {
    const { fs, made } = await emptied()
    expect(await code(async () => await remove(fs))).toBeUndefined()
    expect(await made.existsOnDisk('d')).toBe(false)
    await fs.promises.mkdir('d')
    expect(await code(async () => await fs.promises.readlink('d/link'))).toBe('ENOENT')
  })

  it('keeps a file saved since the folder was listed', async () => {
    const { fs, made, saveAfterListing } = await emptied()
    saveAfterListing()
    expect(await code(async () => await remove(fs))).toBe('ENOTEMPTY')
    expect(await made.readRealFile('d/saved')).toBe('kept')
  })
})
