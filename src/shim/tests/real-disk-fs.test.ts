// The folder a program is given: what is in it, and through links that stay in it, and nothing else of this computer.

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from './support/real-disk-fs.js'

let outside = ''
let root = ''
let disk: RealDiskFs
const refused = expect.objectContaining({ name: 'OrivonError', code: 'denied' }) as Error

beforeEach(async () => {
  outside = mkdtempSync(join(tmpdir(), 'orivon-outside-'))
  root = mkdtempSync(join(tmpdir(), 'orivon-inside-'))
  writeFileSync(join(outside, 'kept'), 'kept')
  mkdirSync(join(root, 'folder'))
  writeFileSync(join(root, 'folder/own'), 'own')
  symlinkSync(join(outside, 'kept'), join(root, 'to-file'))
  symlinkSync(outside, join(root, 'to-folder'), 'junction')
  symlinkSync(join(outside, 'not-yet'), join(root, 'to-nothing'))
  symlinkSync('folder/own', join(root, 'within'))
  disk = await createRealDiskFs(root)
})
afterEach(() => { for (const path of [outside, root]) rmSync(path, { recursive: true, force: true }) })

describe('a link already in the folder that leads outside it', () => {
  const data = new TextEncoder().encode('new')

  it.each(['to-file', 'to-folder/kept', 'to-nothing', 'to-folder/made'])('is refused: %s', async (path) => {
    const { fs } = disk.orivon
    await expect(fs.readFile(path)).rejects.toEqual(refused)
    await expect(fs.writeFile(path, data)).rejects.toEqual(refused)
    await expect(fs.open(path, 'w')).rejects.toEqual(refused)
    await expect(fs.stat(path)).rejects.toEqual(refused)
    expect(() => disk.syncFs.writeFile(path, data)).toThrow(refused)
    expect(() => disk.syncFs.open(path, 'w')).toThrow(refused)
    expect(readFileSync(join(outside, 'kept'), 'utf8')).toBe('kept')
    expect(existsSync(join(outside, 'not-yet'))).toBe(false)
    expect(existsSync(join(outside, 'made'))).toBe(false)
  })

  it('is not listed, made under, or emptied through', async () => {
    const { fs } = disk.orivon
    await expect(fs.readdir('to-folder')).rejects.toEqual(refused)
    await expect(fs.mkdir('to-folder/sub', { recursive: true })).rejects.toEqual(refused)
    await expect(fs.rm('to-folder/kept')).rejects.toEqual(refused)
    await expect(fs.rename('folder/own', 'to-folder/moved')).rejects.toEqual(refused)
    expect(existsSync(join(outside, 'kept'))).toBe(true)
  })

  it('can itself be renamed and removed', async () => {
    const { fs } = disk.orivon
    await fs.rename('to-file', 'moved')
    expect(lstatSync(join(root, 'moved')).isSymbolicLink()).toBe(true)
    await fs.rm('moved')
    await fs.rm('to-nothing')
    expect(readFileSync(join(outside, 'kept'), 'utf8')).toBe('kept')
  })
})

describe('what is in the folder', () => {
  it('is read and written, through a link that stays in it too', async () => {
    const { fs } = disk.orivon
    expect(new TextDecoder().decode(await fs.readFile('within'))).toBe('own')
    await fs.writeFile('within', new TextEncoder().encode('again'))
    expect(await disk.readRealFile('folder/own')).toBe('again')
    await fs.mkdir('a/b', { recursive: true })
    await fs.writeFile('a/b/c', new Uint8Array([1]))
    expect(await fs.readdir('a/b')).toEqual(['c'])
  })
})
