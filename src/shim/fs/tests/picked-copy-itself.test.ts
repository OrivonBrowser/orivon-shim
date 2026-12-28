// A copy whose two ends are one file: a folder picked twice gives two paths and one place on the disk. Also `cp`
// into a picked folder and onto a picked file. Judged on a real folder, over the handles a dialog would give.

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { directoryHandle, fileHandle, tree } from '../../../shim-electron/tests/support/disk-handles.js'
import { holdPickedDirectory, holdPickedFile } from '../../../shim-electron/picked-sync.js'
import { resolvePickedPath } from '../../../shim-electron/picked-paths.js'
import * as shim from '../fs.js'

const fs = shim as unknown as typeof import('node:fs')
const made: string[] = []
function folder (files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'picked-copy-'))
  made.push(root)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}
afterEach(() => { for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 }) })

const report = vi.fn()
const pick = async (root: string): Promise<string> => await holdPickedDirectory(directoryHandle(root), report)
async function settled (path: string): Promise<void> {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') throw new Error('no pick')
  await (resolved.entry.handle as { stat: () => Promise<unknown> }).stat()
}
const disk = (root: string, name: string): string => readFileSync(join(root, name), 'utf8')

const FILES = { 'a.txt': 'kept', 'sub/b.txt': 'also kept' }

describe('a folder picked twice', () => {
  it.each<[string, (from: string, to: string) => unknown]>([
    ['copyFile', async (from, to) => { await fs.promises.copyFile(`${from}/a.txt`, `${to}/a.txt`) }],
    ['copyFile with a forced clone', async (from, to) => { await fs.promises.copyFile(`${from}/a.txt`, `${to}/a.txt`, fs.constants.COPYFILE_FICLONE_FORCE).catch(() => {}) }],
    ['copyFileSync with a forced clone', (from, to) => { try { fs.copyFileSync(`${from}/a.txt`, `${to}/a.txt`, fs.constants.COPYFILE_FICLONE_FORCE) } catch {} }],
    ['cp of a file', async (from, to) => { await fs.promises.cp(`${from}/a.txt`, `${to}/a.txt`) }],
    ['cp of a subfolder', async (from, to) => { await fs.promises.cp(`${from}/sub`, `${to}/sub`, { recursive: true }) }],
    ['cp of the whole folder', async (from, to) => { await fs.promises.cp(from, to, { recursive: true }) }],
    ['cpSync of a subfolder', (from, to) => { fs.cpSync(`${from}/sub`, `${to}/sub`, { recursive: true }) }]
  ])('keeps every file after %s from one pick to the other', async (_name, copy) => {
    const root = folder(FILES)
    const [from, to] = [await pick(root), await pick(root)]
    // Refused as a copy of a file onto itself is; a synchronous one is `EAGAIN` while the two are found to be one.
    await Promise.resolve().then(async () => await copy(from, to)).catch((error: unknown) => {
      expect(['ERR_FS_CP_EINVAL', 'EAGAIN']).toContain((error as { code?: string }).code)
    })
    await settled(to)
    expect([disk(root, 'a.txt'), disk(root, 'sub/b.txt')]).toEqual(['kept', 'also kept'])
  })

  it('keeps a file picked on its own and copied onto itself', async () => {
    const root = folder(FILES)
    const [from, to] = [await holdPickedFile(fileHandle(join(root, 'a.txt')), 'a.txt', report), await holdPickedFile(fileHandle(join(root, 'a.txt')), 'a.txt', report)]
    await fs.promises.copyFile(from, to)
    expect(disk(root, 'a.txt')).toBe('kept')
  })
})

describe('cp between picks', () => {
  it('fills a picked folder, and writes over what is there', async () => {
    const source = folder(FILES)
    const target = folder({ 'a.txt': 'an older and much longer content' })
    const [from, to] = [await pick(source), await pick(target)]
    await fs.promises.cp(from, to, { recursive: true })
    expect([disk(target, 'a.txt'), disk(target, 'sub/b.txt')]).toEqual(['kept', 'also kept'])
  })

  it('writes over a picked file, asynchronously and synchronously', async () => {
    const root = folder({ 'a.txt': 'kept', 'saved.txt': 'an older and much longer content' })
    const from = await pick(root)
    const saved = await holdPickedFile(fileHandle(join(root, 'saved.txt')), 'saved.txt', report)
    await fs.promises.cp(`${from}/a.txt`, saved)
    expect(disk(root, 'saved.txt')).toBe('kept')
    writeFileSync(join(root, 'saved.txt'), 'an older and much longer content')
    fs.cpSync(`${from}/a.txt`, saved)
    await settled(saved)
    expect(disk(root, 'saved.txt')).toBe('kept')
  })

  it('ends when the folder copied to is inside the one copied from', async () => {
    const root = folder({ 'a.txt': 'kept', 'inner/b.txt': 'also kept' })
    const [outer, inner] = [await pick(root), await pick(join(root, 'inner'))]
    await fs.promises.cp(outer, inner, { recursive: true })
    expect(tree(root)).toEqual(['a.txt', 'inner', 'inner/a.txt', 'inner/b.txt', 'inner/inner', 'inner/inner/b.txt'])
    expect(disk(root, 'inner/b.txt')).toBe('also kept')
  })
})
