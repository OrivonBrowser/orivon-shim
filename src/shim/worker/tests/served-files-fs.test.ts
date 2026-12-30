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

describe('open', () => {
  it('opens a folder of shipped files that the app has not made, so that it is not taken for missing', async () => {
    const open = vi.fn(async () => { throw Object.assign(new Error('no'), { code: 'notFound' }) })
    const handle = await over({ open }).open('app', 'r')
    expect((await handle.stat()).isDirectory).toBe(true)
    await expect(over({ open }).open('none', 'r')).rejects.toMatchObject({ code: 'notFound' })
  })
})

describe('a shipped program', () => {
  it('may be run when it is a module or a script, and no other file may', async () => {
    const fs = servedFilesFs({} as StoreFs, [
      { path: 'tool.wasm', bytes: new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) },
      { path: 'run.sh', bytes: new TextEncoder().encode('#!/bin/sh\n') },
      { path: 'data', bytes: new Uint8Array(4) }
    ], '.')
    expect((await fs.stat('tool.wasm')).mode).toBe(0o755)
    expect((await fs.stat('run.sh')).mode).toBe(0o755)
    expect((await fs.stat('data')).mode).toBe(0o644)
  })
})

describe('a folder the served files make', () => {
  it('opens as a folder where the store has none, and leaves every other name to the store', async () => {
    const missing = Object.assign(new Error('nothing there'), { code: 'notFound' })
    const open = vi.fn(async () => { throw missing })
    const fs = over({ open })
    const handle = await fs.open('app', 'r')
    expect((await handle.stat()).isDirectory).toBe(true)
    await expect(fs.open('other', 'r')).rejects.toBe(missing)
  })
})

describe('the time of a shipped folder', () => {
  const later = { size: 0, isFile: false, isDirectory: true, mtimeMs: 123 }
  const at = (names: string[]) => servedFilesFs({ stat: async () => later, readdir: async () => names } as unknown as StoreFs, [{ path: 'fonts/sub/a.ttf', bytes: new Uint8Array(1) }], '.')

  it('is the same at every run while it holds nothing but what the site ships', async () => {
    expect((await at([]).stat('fonts')).mtimeMs).toBe(Date.UTC(1980, 0, 1))
    expect((await at(['sub']).stat('fonts')).mtimeMs).toBe(Date.UTC(1980, 0, 1))
    expect((await at(['a.ttf']).stat('fonts/sub')).mtimeMs).toBe(Date.UTC(1980, 0, 1))
  })

  it('is the app\'s own once the app has put something in it', async () => {
    expect((await at(['sub', 'mine.ttf']).stat('fonts')).mtimeMs).toBe(123)
  })
})

describe('opening a folder that only the shipped files make', () => {
  const missing = async (): Promise<never> => { throw Object.assign(new Error('no such folder'), { code: 'notFound' }) }

  it('answers a folder, and stays not found for what is not one', async () => {
    const fs = over({ open: missing })
    expect((await (await fs.open('app', 'r')).stat()).isDirectory).toBe(true)
    await expect(fs.open('app/nothing', 'r')).rejects.toMatchObject({ code: 'notFound' })
  })
})

describe('a project of 30,000 files', () => {
  it('is walked by its folders, each looked up and never searched for', async () => {
    const files = Array.from({ length: 30_000 }, (_, at) => ({ path: `node_modules/p${String(at % 1500)}/lib/d${String(at % 7)}/f${String(at)}.js`, bytes: new Uint8Array(1) }))
    const missing = async (): Promise<never> => { throw Object.assign(new Error('ENOENT'), { code: 'notFound' }) }
    // Processor time, which a busy machine leaves as it is.
    const start = process.cpuUsage()
    const fs = servedFilesFs({ stat: missing, readdir: missing } as unknown as StoreFs, files, '.')
    let found = 0
    const walk = async (folder: string): Promise<void> => {
      for (const { name, isDirectory } of await fs.readdir(folder, { kinds: true }) as unknown as Array<{ name: string, isDirectory: boolean }>) {
        const path = folder === '.' ? name : `${folder}/${name}`
        if (isDirectory) await walk(path)
        else if ((await fs.stat(path)).isFile) found++
      }
    }
    await walk('.')
    expect(found).toBe(30_000)
    const { user, system } = process.cpuUsage(start)
    expect((user + system) / 1000).toBeLessThan(1000)
  })
})

describe('the root of the app\'s files', () => {
  it('names what is served there, for a browser that does not list it', () => {
    expect(servedFilesFs({} as StoreFs, [{ path: 'package.json', bytes: new Uint8Array(2) }, ...shipped], '.').servedAtRoot()).toEqual(['package.json', 'app'])
  })
})

describe('the folders of a project the app has made none of', () => {
  it('cost a call for the top one, until something is made', async () => {
    const real = new Set<string>()
    const missing = (): Error => Object.assign(new Error('ENOENT'), { code: 'notFound' })
    const stat = vi.fn(async (path: string) => { if (!real.has(path)) throw missing(); return { isDirectory: true, isFile: false, size: 0, mtimeMs: 7 } })
    const readdir = vi.fn(async (path: string) => { if (!real.has(path)) throw missing(); return [...real].filter((each) => each.startsWith(`${path}/`)).map((each) => each.slice(path.length + 1)) })
    const mkdir = async (path: string): Promise<void> => { path.split('/').forEach((_, at, parts) => { real.add(parts.slice(0, at + 1).join('/')) }) }
    const files = ['a/b/c/1', 'a/b/d/2', 'a/e/3'].map((path) => ({ path, bytes: new Uint8Array(1) }))
    const fs = servedFilesFs({ stat, readdir, mkdir } as unknown as StoreFs, files, '.')
    for (const path of ['a', 'a/b', 'a/b/c', 'a/b/d', 'a/e']) {
      expect((await fs.stat(path)).isDirectory).toBe(true)
      await fs.readdir(path)
    }
    expect(stat.mock.calls.length + readdir.mock.calls.length).toBeLessThanOrEqual(2)
    await fs.mkdir('a/b/own', { recursive: true })
    expect(await fs.readdir('a/b')).toEqual(['own', 'c', 'd'])
    expect((await fs.stat('a/b')).mtimeMs).toBe(7)
  })

  it('answer for the names that are not in them, where the app has a folder of its own too', async () => {
    const real = new Map([['m', ['mine.js']]])
    const missing = (): Error => Object.assign(new Error('ENOENT'), { code: 'notFound' })
    const file = { isDirectory: false, isFile: true, size: 1, mtimeMs: 7 }
    const stat = vi.fn(async (path: string) => { if (path === 'm/mine.js' || path === 'm/new.js') return file; if (!real.has(path)) throw missing(); return { isDirectory: true, isFile: false, size: 0, mtimeMs: 7 } })
    const readdir = vi.fn(async (path: string) => { const names = real.get(path); if (names === undefined) throw missing(); return names })
    const writeFile = async (path: string): Promise<void> => { real.get('m')?.push(path.slice(2)) }
    const open = vi.fn(async (): Promise<never> => { throw missing() })
    const fs = servedFilesFs({ stat, readdir, writeFile, open } as unknown as StoreFs, [{ path: 'm/x/index.js', bytes: new Uint8Array(1) }, { path: 'm/y/lib/index.js', bytes: new Uint8Array(1) }], '.')
    for (const name of ['m/x.js', 'm/x.json', 'm/x.node', 'm/z', 'm/x/lib', 'm/x/index', 'm/y/m', 'm/y/lib/m']) await expect(fs.stat(name)).rejects.toMatchObject({ code: 'notFound', platformCode: 'ENOENT' })
    await expect(fs.open('m/x.js', 'r')).rejects.toMatchObject({ code: 'notFound' })
    expect(stat.mock.calls.length + readdir.mock.calls.length + open.mock.calls.length).toBeLessThanOrEqual(2)
    expect(await fs.stat('m/mine.js')).toEqual(file)
    await fs.writeFile('m/new.js', new Uint8Array(1))
    expect(await fs.stat('m/new.js')).toEqual(file)
  })

  it('are not listed again and again for a program that looks for each file it writes', async () => {
    const real = ['here.js']
    const missing = (): Error => Object.assign(new Error('ENOENT'), { code: 'notFound' })
    const stat = async (path: string): Promise<unknown> => {
      if (path === 'm') return { isDirectory: true, isFile: false, size: 0, mtimeMs: 7 }
      if (!real.includes(path.slice(2))) throw missing()
      return { isDirectory: false, isFile: true, size: 1, mtimeMs: 7 }
    }
    let listed = 0
    const readdir = vi.fn(async () => { listed += real.length; return [...real] })
    const writeFile = async (path: string): Promise<void> => { real.push(path.slice(2)) }
    const fs = servedFilesFs({ stat, readdir, writeFile } as unknown as StoreFs, [{ path: 'm/x/index.js', bytes: new Uint8Array(1) }], '.')
    for (let at = 0; at < 1000; at++) {
      const path = `m/${String(at)}.js`
      await expect(fs.stat(path)).rejects.toMatchObject({ code: 'notFound' })
      await fs.writeFile(path, new Uint8Array(1))
      expect(await fs.stat(path)).toMatchObject({ isFile: true })
    }
    expect(listed).toBeLessThan(2000 * 64)
    readdir.mockClear()
    for (let at = 0; at < 200; at++) await expect(fs.stat(`m/none-${String(at)}`)).rejects.toMatchObject({ code: 'notFound' })
    expect(readdir.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('answer for a folder made far below one that was not there', async () => {
    const real = new Set(['m'])
    const missing = (): Error => Object.assign(new Error('ENOENT'), { code: 'notFound' })
    const stat = async (path: string): Promise<unknown> => { if (!real.has(path)) throw missing(); return { isDirectory: true, isFile: false, size: 0, mtimeMs: 7 } }
    const readdir = async (path: string): Promise<string[]> => { if (!real.has(path)) throw missing(); return [...real].filter((each) => each.startsWith(`${path}/`)).map((each) => each.slice(path.length + 1)).filter((name) => !name.includes('/')) }
    const mkdir = async (path: string): Promise<void> => { path.split('/').forEach((_, at, parts) => { real.add(parts.slice(0, at + 1).join('/')) }) }
    const fs = servedFilesFs({ stat, readdir, mkdir } as unknown as StoreFs, [{ path: 'm/x/index.js', bytes: new Uint8Array(1) }], '.')
    for (const path of ['m/y', 'm/x/y', 'm/x/y/z']) await expect(fs.stat(path)).rejects.toMatchObject({ code: 'notFound' })
    await fs.mkdir('m/y/deep/er', { recursive: true })
    await fs.mkdir('m/x/y/z', { recursive: true })
    for (const path of ['m/y', 'm/y/deep', 'm/y/deep/er', 'm/x/y', 'm/x/y/z']) {
      expect(fs.glance?.(path)).not.toBeNull()
      expect((await fs.stat(path)).isDirectory).toBe(true)
    }
  })
})

describe('what a program makes in a folder that the site alone has files in', () => {
  /** A store as orivon.fs is one: nothing is made in a folder that it has not. */
  const store = (): { fs: StoreFs, names: Set<string> } => {
    const names = new Set<string>()
    const missing = (): Error => Object.assign(new Error('ENOENT'), { code: 'notFound', platformCode: 'ENOENT' })
    const above = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
    const make = async (path: string): Promise<void> => { if (above(path) !== '' && !names.has(above(path))) throw missing(); names.add(path) }
    return {
      names,
      fs: {
        stat: async (path: string) => { if (!names.has(path)) throw missing(); return { isDirectory: !path.includes('.'), isFile: path.includes('.'), size: 0, mtimeMs: 7 } },
        readdir: async (path: string) => { if (!names.has(path)) throw missing(); return [...names].filter((each) => above(each) === path).map((each) => each.slice(path.length + 1)) },
        open: async (path: string, flags: string) => { if (flags.startsWith('r') && !names.has(path)) throw missing(); await make(path); return {} },
        writeFile: make,
        mkdir: async (path: string, options?: { recursive?: boolean }) => { if (options?.recursive !== true) { await make(path); return } path.split('/').forEach((_, at, parts) => { names.add(parts.slice(0, at + 1).join('/')) }) },
        rename: async (from: string, to: string) => { if (!names.has(from)) throw missing(); await make(to); names.delete(from) }
      } as unknown as StoreFs
    }
  }
  const files = ['node_modules/dep/index.js', 'node_modules/dep/lib/a.js'].map((path) => ({ path, bytes: new Uint8Array(1) }))
  const WAYS: ReadonlyArray<readonly [string, (fs: StoreFs, path: string) => Promise<unknown>]> = [
    ['open to write', async (fs, path) => await fs.open(path, 'w')],
    ['open to append', async (fs, path) => await fs.open(path, 'a+')],
    ['open what is not there', async (fs, path) => await fs.open(path, 'wx')],
    ['writeFile', async (fs, path) => { await fs.writeFile(path, new Uint8Array(1)) }],
    ['mkdir', async (fs, path) => { await fs.mkdir(path) }],
    ['rename', async (fs, path) => { await fs.writeFile('own.txt', new Uint8Array(1)); await fs.rename('own.txt', path) }]
  ]

  it.each(WAYS)('is made: %s', async (_, way) => {
    for (const folder of ['node_modules', 'node_modules/dep', 'node_modules/dep/lib']) {
      const { fs: under, names } = store()
      const fs = servedFilesFs(under, files, '.')
      // Looked at before, as programs do: what was seen then is not believed after.
      expect((await fs.stat(folder)).isDirectory).toBe(true)
      await way(fs, `${folder}/.cache`)
      expect(names.has(`${folder}/.cache`)).toBe(true)
      expect(await fs.readdir(folder)).toContain('.cache')
    }
  })

  it('is not made in a folder that nobody has, and makes none for a file that is only read', async () => {
    const { fs: under, names } = store()
    const fs = servedFilesFs(under, files, '.')
    for (const [, way] of WAYS) await expect(way(fs, 'node_modules/none/.cache')).rejects.toMatchObject({ code: 'notFound' })
    for (const flags of ['r', 'r+']) await expect(fs.open('node_modules/dep/none', flags)).rejects.toMatchObject({ code: 'notFound' })
    expect([...names].filter((name) => name.startsWith('node_modules/none'))).toEqual([])
    expect(names.has('node_modules/dep')).toBe(false)
  })

  it('makes no folder for a rename of what is not there', async () => {
    const { fs: under, names } = store()
    await expect(servedFilesFs(under, files, '.').rename('none.txt', 'node_modules/dep/none.txt')).rejects.toMatchObject({ code: 'notFound' })
    expect([...names]).toEqual([])
  })

  it('is refused as the store refuses it, in the middle too, and made once the store takes it', async () => {
    const refusal = (): Error => Object.assign(new Error('ENOSPC'), { code: 'quota' })
    const shown = async (fs: StoreFs): Promise<unknown[]> => [(await fs.stat('node_modules/dep')).mtimeMs, await fs.readdir('node_modules'), await fs.readdir('node_modules/dep'), (await fs.stat('node_modules/dep/lib')).isDirectory]
    for (const [, way] of WAYS) {
      // It is full after so many folders of the three, and then for what goes into them.
      for (let room = 0; room < 4; room++) {
        const { fs: under, names } = store()
        let full = true
        const { mkdir } = under
        const fs = servedFilesFs({
          ...under,
          mkdir: async (path: string, options?: { recursive?: boolean }) => {
            if (!full || options?.recursive !== true) { await mkdir(path, options as { recursive: true }); return }
            for (const part of path.split('/').map((_, at, parts) => parts.slice(0, at + 1).join('/')).slice(0, room)) names.add(part)
            if (room < 3) throw refusal()
          },
          ...Object.fromEntries((['open', 'writeFile', 'rename'] as const).map((name) => [name, async (...given: [string, string]) => {
            if (full && room === 3 && names.has('node_modules/dep/lib') && given.some((path) => path.startsWith('node_modules/'))) throw refusal()
            return await (under[name] as (...given: [string, string]) => Promise<unknown>)(...given)
          }]))
        } as unknown as StoreFs, files, '.')
        const before = await shown(fs)
        const made = way(fs, 'node_modules/dep/lib/.cache')
        // The last of the ways that has nothing to refuse it: a folder in the folders that were made.
        if (room === 3 && way === WAYS[4]?.[1]) { await made; continue }
        await expect(made, String(room)).rejects.toMatchObject({ code: 'quota' })
        expect(await shown(fs)).toEqual(before)
        expect(await fs.readdir('node_modules/dep/lib')).toEqual(['a.js'])
        full = false
        await way(fs, 'node_modules/dep/lib/.cache')
        expect(await fs.readdir('node_modules/dep/lib')).toEqual(['.cache', 'a.js'])
      }
    }
  })

  it('is refused where the folder itself is there', async () => {
    const { fs: under } = store()
    const fs = servedFilesFs(under, files, '.')
    await expect(fs.mkdir('node_modules/dep')).rejects.toMatchObject({ code: 'exists', platformCode: 'EEXIST' })
    await fs.mkdir('node_modules/dep', { recursive: true })
    expect(await fs.readdir('node_modules/dep')).toEqual(['index.js', 'lib'])
  })
})
