// The site's root folder listed from the shim's index of it (root-index.ts, root-list.ts), over a real directory whose
// root `orivon.fs` refuses as the browser does, beside Node 24.11.1 on a folder of its own.

import nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

let disk: RealDiskFs
let nodeFolder: string
let home: string

beforeEach(async () => {
  home = process.cwd()
  disk = await createRealDiskFs()
  nodeFolder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-root-'))
})

afterEach(async () => {
  process.chdir(home)
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk.cleanup()
  nodeFs.rmSync(nodeFolder, { recursive: true, force: true })
})

/** Long enough for a message between realms and the marks written behind a call. */
const settled = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 50))

/** A realm of the app over the one disk: the page's (no synchronous channel) or a Worker's. */
async function realm (twin: boolean): Promise<Fs> {
  vi.resetModules()
  ;(globalThis as GlobalWithOrivon).orivon = (twin ? { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } : disk.orivon) as unknown as Orivon
  return await import('../fs.js')
}

/** The same steps on the shim and on Node, each in its folder, their listings compared. */
async function both (steps: (fs: Fs, at: (path: string) => string) => Promise<unknown>, twin = true): Promise<{ node: unknown, shim: unknown }> {
  const onNode = { ...nodeFs, promises: nodeFs.promises } as unknown as Fs
  const node = await steps(onNode, (path) => join(nodeFolder, path))
  const shim = await steps(await realm(twin), (path) => path)
  return { node, shim }
}

async function tree (fs: Fs, at: (path: string) => string): Promise<void> {
  await fs.promises.writeFile(at('b.txt'), 'b')
  await fs.promises.mkdir(at('dir/inner'), { recursive: true })
  await fs.promises.writeFile(at('dir/inner/c.js'), 'c')
  await fs.promises.writeFile(at('a.js'), 'a')
  await fs.promises.writeFile(at('.dot'), '')
  await fs.promises.symlink('a.js', at('link'))
}

const names = (entries: readonly unknown[]): string[] => entries.map(String)
const kinds = (entries: ReadonlyArray<{ name: string, isFile: () => boolean, isDirectory: () => boolean, isSymbolicLink: () => boolean }>): string[] =>
  entries.map((entry) => `${entry.name}:${entry.isSymbolicLink() ? 'l' : entry.isDirectory() ? 'd' : 'f'}`)

describe('readdir of the root', () => {
  for (const [form, twin] of [['page', false], ['worker', true]] as const) {
    // Node on Windows lists a folder in another order.
    it.skipIf(process.platform === 'win32')(`lists what was made, as Node does (${form})`, async () => {
      const { node, shim } = await both(async (fs, at) => {
        await tree(fs, at)
        return {
          names: names(await fs.promises.readdir(at('.'))),
          types: kinds(await fs.promises.readdir(at('.'), { withFileTypes: true })),
          recursive: names(await fs.promises.readdir(at('.'), { recursive: true })),
          slash: names(await fs.promises.readdir(at('./')))
        }
      }, twin)
      expect(shim).toEqual(node)
    })

    it.skipIf(process.platform === 'win32')(`drops what is removed or renamed away, and keeps what arrives (${form})`, async () => {
      const { node, shim } = await both(async (fs, at) => {
        await tree(fs, at)
        const seen: string[][] = []
        const list = async (): Promise<void> => { seen.push(names(await fs.promises.readdir(at('.')))) }
        await fs.promises.rm(at('a.js'))
        await fs.promises.rename(at('b.txt'), at('z.txt'))
        await list()
        await fs.promises.rm(at('dir'), { recursive: true })
        await fs.promises.rename(at('z.txt'), at('b.txt'))
        await fs.promises.writeFile(at('a.js'), 'again')
        await list()
        return seen
      }, twin)
      expect(shim).toEqual(node)
    })
  }

  it('answers the sync forms, opendir and a second realm from the same index', async () => {
    const first = await realm(true)
    first.writeFileSync('one', '1')
    first.mkdirSync('two')
    const second = await realm(true)
    expect(second.readdirSync('.')).toEqual(['one', 'two'])
    expect(kinds(second.readdirSync('.', { withFileTypes: true }) as never)).toEqual(['one:f', 'two:d'])
    const dir = second.opendirSync('.')
    expect([dir.readSync()?.name, dir.readSync()?.name, dir.readSync()]).toEqual(['one', 'two', null])
    dir.closeSync()
  })

  it('never shows the shim\'s own folders, and learns a file made before the index from a stat', async () => {
    nodeFs.writeFileSync(join(disk.root, 'old.txt'), 'made without the shim')
    nodeFs.mkdirSync(join(disk.root, '.orivon-shim-sync'))
    const fs = await realm(false)
    expect(await fs.promises.readdir('.')).toEqual([])
    await fs.promises.stat('old.txt')
    await expect(fs.promises.stat('.orivon-shim-sync')).rejects.toMatchObject({ code: 'ENOENT' })
    await fs.promises.symlink('old.txt', 'alias')
    expect(await fs.promises.readdir('.')).toEqual(['alias', 'old.txt'])
  })

  it('drops a name whose file another program removed', async () => {
    const fs = await realm(false)
    await fs.promises.writeFile('gone.txt', '')
    expect(await fs.promises.readdir('.')).toEqual(['gone.txt'])
    nodeFs.rmSync(join(disk.root, 'gone.txt'))
    expect(await fs.promises.readdir('.')).toEqual([])
    await settled()
    expect(nodeFs.readdirSync(join(disk.root, '.orivon-shim-root'))).toEqual([])
  })

  it('writes a name again after another realm removed it', async () => {
    const first = await realm(false)
    await first.promises.writeFile('x', '')
    const second = await realm(false)
    await second.promises.rm('x')
    await second.promises.readdir('.')
    await settled()
    await first.promises.writeFile('x', '')
    await settled()
    expect(await second.promises.readdir('.')).toEqual(['x'])
  })
})

describe('glob and cp from the working folder', () => {
  it('walk the folder process.chdir set', async () => {
    // Node on Windows writes a found path with backslashes; the shim is Node on Linux.
    const slashed = (found: unknown): string[] => names(found as Parameters<typeof names>[0]).map((name) => name.replaceAll('\\', '/')).sort()
    const run = async (fs: Fs, move: () => void): Promise<unknown> => {
      await fs.promises.mkdir('work/sub', { recursive: true })
      await fs.promises.writeFile('work/a.js', 'a')
      await fs.promises.writeFile('work/sub/b.js', 'b')
      await fs.promises.writeFile('top.js', 'top')
      move()
      const found = slashed(fs.globSync('**/*.js'))
      const excluded = slashed(fs.globSync('**/*.js', { exclude: ['sub/**'] }))
      await fs.promises.cp('.', '../copy', { recursive: true })
      return { found, excluded, copied: slashed(await fs.promises.readdir('../copy', { recursive: true })) }
    }
    process.chdir(nodeFolder)
    const node = await run(nodeFs as unknown as Fs, () => { process.chdir('work') })
    process.chdir(home)
    const fs = await realm(true)
    let cwd = '/orivon/app'
    const spy = vi.spyOn(process, 'cwd').mockImplementation(() => cwd)
    try {
      const shim = await run(fs, () => { cwd = '/orivon/app/work' })
      expect(shim).toEqual(node)
    } finally {
      spy.mockRestore()
    }
  })
})
