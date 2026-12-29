// A folder the person picked, on a disk that takes `A` for `a`: its files are read under either name, and written under
// their own alone.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DirectoryHandle } from '../../../contracts/handles.js'
import { holdPickedDirectory } from '../../../shim-electron/picked-sync.js'
import { type Disk, foldingDisk, type FoldingDisk } from '../../tests/support/folding-disk.js'
import fs from '../fs.js'

let disk: FoldingDisk
afterEach(() => { vi.unstubAllGlobals(); disk.remove() })

const report = vi.fn()

async function pick (kind: Disk): Promise<string> {
  disk = foldingDisk(kind)
  vi.stubGlobal('navigator', { platform: kind === 'linux' ? 'Linux x86_64' : kind === 'macos' ? 'MacIntel' : 'Win32', locks: navigator.locks })
  mkdirSync(join(disk.root, 'Docs'))
  writeFileSync(join(disk.root, 'Readme'), 'the person\'s')
  writeFileSync(join(disk.root, 'Docs/a'), 'a')
  const { fs: calls } = disk.orivon as unknown as { fs: Record<string, (...args: any[]) => any> }
  const top = (path?: string): string => path ?? '.'
  return await holdPickedDirectory({ ...calls, id: 'p', closed: new Promise(() => {}), close: async () => {}, readdir: async (path?: string, ...rest: unknown[]) => await calls['readdir']!(top(path), ...rest), stat: async (path?: string) => await calls['stat']!(top(path)) } as unknown as DirectoryHandle, report, undefined, false)
}

describe.each(['windows', 'macos'] as const)('a picked folder on a disk of %s', (kind) => {
  it('is read under any case, and refuses to write over a file of another', async () => {
    const root = await pick(kind)
    const p = fs.promises
    expect(await p.readFile(`${root}/readme`, 'utf8')).toBe('the person\'s')
    const refused = { code: 'EEXIST' }
    await expect(p.writeFile(`${root}/readme`, 'x')).rejects.toMatchObject(refused)
    await expect(p.open(`${root}/README`, 'w')).rejects.toMatchObject(refused)
    await expect(p.open(`${root}/README`, 'r+')).rejects.toMatchObject(refused)
    await expect(p.appendFile(`${root}/README`, 'x')).rejects.toMatchObject(refused)
    await expect(p.rename(`${root}/Docs/a`, `${root}/readme`)).rejects.toMatchObject(refused)
    await expect(p.writeFile(`${root}/docs/a`, 'x')).rejects.toMatchObject(refused)
    expect([readFileSync(join(disk.root, 'Readme'), 'utf8'), readFileSync(join(disk.root, 'Docs/a'), 'utf8')]).toEqual(['the person\'s', 'a'])
  })

  it('removes and moves nothing under another name than its own', async () => {
    const root = await pick(kind)
    const p = fs.promises
    const missing = { code: 'ENOENT' }
    await expect(p.unlink(`${root}/readme`)).rejects.toMatchObject(missing)
    await expect(p.rename(`${root}/readme`, `${root}/x`)).rejects.toMatchObject(missing)
    await expect(p.rm(`${root}/docs`, { recursive: true })).rejects.toMatchObject(missing)
    await p.rm(`${root}/README`, { force: true })
    expect(readdirSync(disk.root).sort()).toEqual(['Docs', 'Readme'])
    await p.unlink(`${root}/Readme`)
    expect(readdirSync(disk.root)).toEqual(['Docs'])
  })

  it('writes nothing where the folder cannot be asked which name the file has', async () => {
    const root = await pick(kind)
    for (const [call, code] of [['readdir', 'timeout'], ['stat', 'limit']] as const) {
      disk.before = (member) => { if (member === call) throw Object.assign(new Error('requests too frequently'), { name: 'OrivonError', code }) }
      await expect(fs.promises.writeFile(`${root}/readme`, 'x')).rejects.toBeDefined()
      disk.before = undefined
      expect(readFileSync(join(disk.root, 'Readme'), 'utf8')).toBe('the person\'s')
    }
  }, 20_000)

  it('writes what is there under its own name, what is new, and a name whose case alone changes', async () => {
    const root = await pick(kind)
    const p = fs.promises
    await p.writeFile(`${root}/Readme`, 'saved')
    await p.writeFile(`${root}/new`, 'new')
    await p.rename(`${root}/Readme`, `${root}/README`)
    expect(readdirSync(disk.root).sort()).toEqual(['Docs', 'README', 'new'])
    expect(readFileSync(join(disk.root, 'README'), 'utf8')).toBe('saved')
  })

  it('a write in synchronous code that would lose the person\'s file is said to have failed', async () => {
    const root = await pick(kind)
    report.mockClear()
    try { fs.writeFileSync(`${root}/readme`, 'x') } catch { /* refused at once is as good */ }
    await vi.waitFor(async () => {
      await fs.promises.stat(`${root}/Docs`).catch(() => {})
      expect(readFileSync(join(disk.root, 'Readme'), 'utf8')).toBe('the person\'s')
      expect(report).toHaveBeenCalled()
    })
  })
})

it('on Linux nothing is asked besides the call', async () => {
  const root = await pick('linux')
  disk.asked = []
  await fs.promises.writeFile(`${root}/readme`, 'x')
  expect(disk.asked.filter((each) => !each.startsWith('writeFile'))).toEqual([])
  expect((disk.sync['readdir']!('.') as string[]).sort()).toEqual(['Docs', 'Readme', 'readme'])
})
