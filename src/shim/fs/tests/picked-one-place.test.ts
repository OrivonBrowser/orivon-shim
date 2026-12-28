// Two picks of one place: a folder picked twice, or a folder and one inside it, gives two paths to one file.
// A move or a copy between them must not lose it. Judged on real folders, over the handles a dialog would give.

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { directoryHandle, tree } from '../../../shim-electron/tests/support/disk-handles.js'
import { holdPickedDirectory } from '../../../shim-electron/picked-sync.js'
import { resolvePickedPath } from '../../../shim-electron/picked-paths.js'
import type { DirectoryHandle } from '../../../contracts/handles.js'
import * as shim from '../fs.js'

const fs = shim as unknown as typeof import('node:fs')
const made: string[] = []
function folder (files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'picked-place-'))
  made.push(root)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}
afterEach(() => { for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 }) })

const report = vi.fn()
const pick = async (root: string, handle: DirectoryHandle = directoryHandle(root)): Promise<string> => await holdPickedDirectory(handle, report)
async function settled (path: string): Promise<void> {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') throw new Error('no pick')
  await (resolved.entry.handle as { stat: () => Promise<unknown> }).stat()
}
const disk = (root: string, name: string): string => readFileSync(join(root, name), 'utf8')
const FILES = { 'a.txt': 'kept', 'sub/b.txt': 'also kept', 'sub/deep/c.txt': 'third' }

/** A folder picked twice, a folder and one inside it, and the other way round: two paths to `sub/b.txt`. */
const PAIRS: Array<[string, (root: string) => Promise<[string, string]>]> = [
  ['the same folder twice', async (root) => [`${await pick(root)}/sub`, `${await pick(root)}/sub`]],
  ['a folder, then one inside it', async (root) => [`${await pick(root)}/sub`, await pick(join(root, 'sub'))]],
  ['a folder inside, then the one around it', async (root) => [await pick(join(root, 'sub')), `${await pick(root)}/sub`]]
]

async function code (call: () => unknown): Promise<string | undefined> {
  try { await call(); return undefined } catch (error) { return (error as { code?: string }).code }
}

/** A synchronous call that has to find something out first is EAGAIN, and answers in a later task. */
async function later<T> (call: () => T): Promise<T> {
  for (let turn = 0; ; turn++) {
    try { return call() } catch (error) {
      if ((error as { code?: string }).code !== 'EAGAIN' || turn > 50) throw error
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}

describe.each(PAIRS)('%s', (_name, two) => {
  it('renames a file from one to the other inside the place, and onto itself does nothing', async () => {
    const root = folder(FILES)
    const [from, to] = await two(root)
    await fs.promises.rename(`${from}/b.txt`, `${to}/b.txt`)
    expect(tree(root)).toEqual(['a.txt', 'sub', 'sub/b.txt', 'sub/deep', 'sub/deep/c.txt'])
    await fs.promises.rename(`${from}/b.txt`, `${to}/moved.txt`)
    expect(tree(root)).toEqual(['a.txt', 'sub', 'sub/deep', 'sub/deep/c.txt', 'sub/moved.txt'])
    expect(disk(root, 'sub/moved.txt')).toBe('also kept')
    expect(await fs.promises.readFile(`${to}/moved.txt`, 'utf8')).toBe('also kept')
    expect(await code(async () => { await fs.promises.rename(`${from}/b.txt`, `${to}/b.txt`) })).toBe('ENOENT')
  })

  it('renames synchronously too, keeping the file', async () => {
    const root = folder(FILES)
    const [from, to] = await two(root)
    await later(() => { fs.renameSync(`${from}/b.txt`, `${to}/b.txt`) })
    fs.renameSync(`${from}/b.txt`, `${to}/moved.txt`)
    expect(fs.readFileSync(`${to}/moved.txt`, 'utf8')).toBe('also kept')
    await settled(from)
    await settled(to)
    expect(tree(root)).toEqual(['a.txt', 'sub', 'sub/deep', 'sub/deep/c.txt', 'sub/moved.txt'])
  })

  it('copies a file onto itself as Node does, and says they are one file', async () => {
    const root = folder(FILES)
    const [from, to] = await two(root)
    const [a, b] = [`${from}/b.txt`, `${to}/b.txt`]
    await fs.promises.copyFile(a, b)
    expect(await code(async () => { await fs.promises.copyFile(a, b, fs.constants.COPYFILE_EXCL) })).toBe('EEXIST')
    expect(await code(async () => { await fs.promises.cp(a, b) })).toBe('ERR_FS_CP_EINVAL')
    expect(await code(() => { fs.cpSync(a, b) })).toBe('ERR_FS_CP_EINVAL')
    const [one, other] = [await fs.promises.stat(a), await fs.promises.stat(b)]
    expect([other.ino, other.dev]).toEqual([one.ino, one.dev])
    expect(fs.statSync(a).ino).toBe(fs.statSync(b).ino)
    expect(disk(root, 'sub/b.txt')).toBe('also kept')
  })

  it('refuses a synchronous cp of a file onto itself once it is known', async () => {
    const root = folder(FILES)
    const [from, to] = await two(root)
    expect(await code(async () => { await later(() => { fs.cpSync(`${from}/b.txt`, `${to}/b.txt`) }) })).toBe('ERR_FS_CP_EINVAL')
    fs.copyFileSync(`${from}/b.txt`, `${to}/b.txt`)
    await settled(to)
    expect(disk(root, 'sub/b.txt')).toBe('also kept')
  })

  it('refuses a cp of the folder onto itself, and leaves nothing behind', async () => {
    const root = folder(FILES)
    const [from, to] = await two(root)
    expect(await code(async () => { await fs.promises.cp(from, to, { recursive: true }) })).toBe('ERR_FS_CP_EINVAL')
    expect(tree(root)).toEqual(['a.txt', 'sub', 'sub/b.txt', 'sub/deep', 'sub/deep/c.txt'])
  })
})

describe('two folders that hold files of the same names', () => {
  const two = async (): Promise<{ one: string, other: string, from: string, to: string }> => {
    const [one, other] = [folder(FILES), folder(FILES)]
    return { one, other, from: await pick(one), to: await pick(other) }
  }

  it('stay two places: a rename is EXDEV, a copy is made, the files are two', async () => {
    const { one, other, from, to } = await two()
    expect(await code(async () => { await fs.promises.rename(`${from}/a.txt`, `${to}/a.txt`) })).toBe('EXDEV')
    expect((await fs.promises.stat(`${from}/a.txt`)).ino).not.toBe((await fs.promises.stat(`${to}/a.txt`)).ino)
    writeFileSync(join(other, 'sub/b.txt'), 'old')
    await fs.promises.cp(from, to, { recursive: true })
    expect(disk(other, 'sub/b.txt')).toBe('also kept')
    expect([tree(one), tree(other)]).toEqual([tree(one), tree(one)])
    expect(tree(other)).toEqual(['a.txt', 'sub', 'sub/b.txt', 'sub/deep', 'sub/deep/c.txt'])
  })

  it('answer a synchronous rename and copy once they are told apart', async () => {
    const { from, to, other } = await two()
    expect(await code(async () => { await later(() => { fs.renameSync(`${from}/a.txt`, `${to}/a.txt`) }) })).toBe('EXDEV')
    await later(() => { fs.copyFileSync(`${from}/sub/b.txt`, `${to}/sub/b.txt`) })
    fs.cpSync(`${from}/a.txt`, `${to}/a.txt`)
    await settled(to)
    expect(tree(other)).toEqual(['a.txt', 'sub', 'sub/b.txt', 'sub/deep', 'sub/deep/c.txt'])
  })

  it('answer a synchronous rename to a new name as before, at once', async () => {
    const { from, to } = await two()
    expect(await code(() => { fs.renameSync(`${from}/a.txt`, `${to}/new.txt`) })).toBe('EXDEV')
  })

  it('answer as before where the other cannot be written', async () => {
    const [one, other] = [folder(FILES), folder(FILES)]
    const refused = async (): Promise<never> => { throw Object.assign(new Error('denied'), { code: 'denied' }) }
    const from = await pick(one)
    const to = await pick(other, { ...directoryHandle(other), writeFile: refused, rename: refused })
    expect(await code(async () => { await fs.promises.rename(`${from}/a.txt`, `${to}/a.txt`) })).toBe('EXDEV')
    expect(await code(() => { fs.renameSync(`${from}/a.txt`, `${to}/a.txt`) })).toBe('EXDEV')
    expect(tree(other)).toEqual(tree(one))
  })
})

describe('a marker that could not be removed', () => {
  it('is not listed, and is removed later', async () => {
    const root = folder(FILES)
    let failing = true
    const real = directoryHandle(root)
    const handle = { ...real, rm: async (path: string, opts?: { recursive?: boolean }) => { if (failing) throw new Error('busy'); await real.rm(path, opts) } }
    const from = await pick(root)
    const to = await pick(root, handle)
    await fs.promises.copyFile(`${from}/a.txt`, `${to}/a.txt`)
    expect(tree(root).length).toBe(6)
    for (const at of [from, to]) expect((await fs.promises.readdir(at)).sort()).toEqual(['a.txt', 'sub'])
    expect(fs.readdirSync(to)).toEqual(['a.txt', 'sub'])
    failing = false
    const other = folder(FILES)
    await fs.promises.rename(`${from}/sub/b.txt`, `${await pick(other)}/sub/b.txt`).catch(() => {})
    expect(tree(root)).toEqual(['a.txt', 'sub', 'sub/b.txt', 'sub/deep', 'sub/deep/c.txt'])
  })
})
