// Exercises fs.promises (fs/promises.ts) directly -- fs/tests/fs.test.ts
// already proves fs/fs.ts's callback family shares the SAME core
// (fs/core.ts), so this file's job is proving the promise surface
// itself resolves/rejects correctly, not re-testing encoding or error
// mapping a second time.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { FileStat } from '../../../contracts/handles.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { PageBuffer } from '../../tests/support/page-buffer.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

function orivonError (code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** `errno` makes a missing path fail as the broker's real answer does, carrying the platform's `ENOENT`. */
function installFakeOrivon (fake: { errno?: boolean } = {}): {
  files: Map<string, Uint8Array>
  stats: Map<string, FileStat>
  openCalls: Array<{ path: string, flags: string }>
  mkdirCalls: Array<{ path: string, opts: unknown }>
} {
  const files = new Map<string, Uint8Array>()
  const stats = new Map<string, FileStat>()
  const openCalls: Array<{ path: string, flags: string }> = []
  const mkdirCalls: Array<{ path: string, opts: unknown }> = []

  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    fs: {
      readFile: async (path: string) => {
        const data = files.get(path)
        if (data === undefined) throw orivonError('notFound', 'no such file')
        return data
      },
      writeFile: async (path: string, data: Uint8Array) => { files.set(path, data) },
      // The folder of the shim's index of the root's names (root-index.ts) is not a call of the app's.
      mkdir: async (path: string, opts?: unknown) => { if (path !== '.orivon-shim-root') mkdirCalls.push({ path, opts }) },
      readdir: async (path: string) => (path === 'torrents' ? ['a.bin', 'b.bin'] : []),
      stat: async (path: string) => {
        const stat = stats.get(path)
        if (stat === undefined) throw Object.assign(orivonError('notFound', 'no such file'), fake.errno === true ? { platformCode: 'ENOENT' } : {})
        return stat
      },
      rm: async () => {},
      rename: async () => {},
      open: async (path: string, flags: string) => {
        openCalls.push({ path, flags })
        const fake = createFakeFileHandle(files.get(path) ?? new Uint8Array(0))
        const write = fake.handle.write.bind(fake.handle)
        fake.handle.write = async (opts) => { const n = await write(opts); files.set(path, fake.bytes()); return n }
        return fake.handle
      }
    }
  } as unknown as Orivon)

  return { files, stats, openCalls, mkdirCalls }
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('fs.promises', () => {
  it('writeFile then readFile round-trips bytes as a real Buffer', async () => {
    const { files } = installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    await promises.writeFile('x', new Uint8Array([1, 2, 3]))
    expect(files.get('x')).toEqual(new Uint8Array([1, 2, 3]))
    const data = await promises.readFile('x')
    expect(PageBuffer.isBuffer(data)).toBe(true)
  })

  it('readFile respects an encoding option', async () => {
    installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    await promises.writeFile('x', '{"ok":true}')
    expect(await promises.readFile('x', 'utf8')).toBe('{"ok":true}')
  })

  it('appendFile opens with flags \'a\' -- a real append, sharing fs/core.ts\'s doAppendFile with the callback surface', async () => {
    const { files, openCalls } = installFakeOrivon()
    files.set('log', new TextEncoder().encode('first\n'))
    const { default: promises } = await import('../promises.js')
    await promises.appendFile('log', 'second\n')
    expect(openCalls).toEqual([{ path: 'log', flags: 'a' }])
    expect(new TextDecoder().decode(files.get('log'))).toBe('first\nsecond\n')
  })

  it('access resolves for an existing path and rejects Node-shaped for a missing one', async () => {
    const { stats } = installFakeOrivon()
    stats.set('x', { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 })
    const { default: promises } = await import('../promises.js')
    await expect(promises.access('x')).resolves.toBeUndefined()
    await expect(promises.access('missing')).rejects.toMatchObject({ code: 'notFound' })
  })

  it('unlink rides rm with no options', async () => {
    installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    await expect(promises.unlink('x')).resolves.toBeUndefined()
  })

  it('mkdir / readdir / stat / rm / rename all resolve through the same core as the callback family', async () => {
    const { stats } = installFakeOrivon({ errno: true })
    stats.set('piece-0', { size: 10, isFile: true, isDirectory: false, mtimeMs: 1000 })
    stats.set('x', { size: 10, isFile: true, isDirectory: false, mtimeMs: 1000 })
    const { default: promises } = await import('../promises.js')
    await expect(promises.mkdir('torrents/abc', { recursive: true })).resolves.toBe('torrents')
    await expect(promises.readdir('torrents')).resolves.toEqual(['a.bin', 'b.bin'])
    const stat = await promises.stat('piece-0')
    expect(stat.isFile()).toBe(true)
    await expect(promises.rm('x', { recursive: true })).resolves.toBeUndefined()
    await expect(promises.rename('a', 'b')).resolves.toBeUndefined()
  })

  it('mkdir answers the first folder a recursive call made, kept as the app wrote it, and nothing otherwise', async () => {
    const { stats, mkdirCalls } = installFakeOrivon({ errno: true })
    const folder = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
    stats.set('torrents', folder)
    stats.set('made', folder)
    const { default: promises } = await import('../promises.js')
    await expect(promises.mkdir('torrents/abc/def', { recursive: true })).resolves.toBe('torrents/abc')
    await expect(promises.mkdir('fresh/a/b', { recursive: true })).resolves.toBe('fresh')
    await expect(promises.mkdir('./fresh2/a', { recursive: true })).resolves.toBe('./fresh2')
    await expect(promises.mkdir('made', { recursive: true })).resolves.toBeUndefined()
    await expect(promises.mkdir('plain')).resolves.toBeUndefined()
    await expect(promises.mkdir('plain2', { recursive: false })).resolves.toBeUndefined()
    await expect(promises.mkdir('plain3', 0o755)).resolves.toBeUndefined()
    expect(mkdirCalls.map((call) => call.path)).toEqual(['torrents/abc/def', 'fresh/a/b', './fresh2/a', 'made', 'plain', 'plain2', 'plain3'])
  })

  it('mkdir checks its mode and recursive as Node does and keeps neither', async () => {
    const { mkdirCalls } = installFakeOrivon({ errno: true })
    const { default: promises } = await import('../promises.js')
    await expect(promises.mkdir('m1', { mode: 'abc' })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
    await expect(promises.mkdir('m2', { mode: -1 })).rejects.toMatchObject({ code: 'ERR_OUT_OF_RANGE' })
    await expect(promises.mkdir('m3', { recursive: 1 as never })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    await expect(promises.mkdir('m4', { mode: '0777' })).resolves.toBeUndefined()
    await expect(promises.mkdir(5 as never)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    expect(mkdirCalls).toEqual([{ path: 'm4', opts: undefined }])
  })

  it('open routes to the same fs.open/local-cursor mechanism as the callback family', async () => {
    const { openCalls } = installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    const handle = await promises.open('piece-0', 'r+')
    expect(typeof handle.fd).toBe('number')
    expect(openCalls).toEqual([{ path: 'piece-0', flags: 'r+' }])
  })

  it('constants carries the same object fs.constants does, every one of Node 24\'s Linux names', async () => {
    installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    const fs = (await import('../fs.js')).default
    expect(promises.constants).toBe(fs.constants)
    expect(Object.keys(promises.constants)).toHaveLength(56)
    expect(promises.constants.O_SYNC).toBe(1052672)
    expect(promises.constants.COPYFILE_FICLONE_FORCE).toBe(4)
  })

  it('rmdir removes an empty directory with no recursive option', async () => {
    const { stats } = installFakeOrivon()
    stats.set('empty-dir', { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 })
    const { default: promises } = await import('../promises.js')
    await expect(promises.rmdir('empty-dir')).resolves.toBeUndefined()
  })

  it('rmdir is ENOTEMPTY for a non-empty directory', async () => {
    const { stats } = installFakeOrivon()
    stats.set('torrents', { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 })
    const { default: promises } = await import('../promises.js')
    await expect(promises.rmdir('torrents')).rejects.toMatchObject({ code: 'ENOTEMPTY' })
  })

  it('rmdir({ recursive: true }) looks at the path first, as Node does, then removes the tree', async () => {
    const { stats } = installFakeOrivon({ errno: true })
    stats.set('a-tree', { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 })
    stats.set('a-file', { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 })
    const { default: promises } = await import('../promises.js')
    await expect(promises.rmdir('a-tree', { recursive: true })).resolves.toBeUndefined()
    await expect(promises.rmdir('gone', { recursive: true })).rejects.toMatchObject({ code: 'ENOENT', syscall: 'stat' })
    await expect(promises.rmdir('a-file', { recursive: true })).rejects.toMatchObject({ code: 'ENOTDIR', syscall: 'rmdir' })
  })

  it('realpath resolves to the normalised absolute path under the virtual root', async () => {
    const { stats } = installFakeOrivon()
    stats.set('settings.json', { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 })
    const { default: promises } = await import('../promises.js')
    await expect(promises.realpath('settings.json')).resolves.toBe(`${VIRTUAL_ROOT}/settings.json`)
  })

  it('realpath rejects Node-shaped for a missing path', async () => {
    installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    await expect(promises.realpath('missing')).rejects.toMatchObject({ code: 'notFound' })
  })

  it('every other member is named, not silently absent (A135) -- reading one is safe (A169), only calling it refuses', async () => {
    installFakeOrivon()
    const { default: promises } = await import('../promises.js')
    const { OrivonShimError } = await import('../../errors.js')
    const rec = promises as unknown as Record<string, () => unknown>
    expect(() => rec.unbuiltMember).not.toThrow()
    expect(() => rec.unbuiltMember!()).toThrow(OrivonShimError)
  })
})
