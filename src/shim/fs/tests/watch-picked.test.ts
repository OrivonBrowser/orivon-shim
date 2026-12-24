// fs.watch in a folder the person picked: another program's writes, which no notice carries, are found by looking.

import type { DirectoryHandle } from '../../../contracts/handles.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { loadShim, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  vi.useRealTimers()
  await unloadShim()
})

describe('fs.watch of a picked folder', () => {
  it('tells a file another program makes and removes, and stops when closed', async () => {
    const { fs } = await loadShim('worker')
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const fake = createFakeDirectoryHandle()
    const folder = registerPickedDirectory(fake.handle)
    vi.useFakeTimers()
    const events: Array<[string, unknown]> = []
    const watcher = fs.watch(folder, (kind, name) => { events.push([kind, name]) })
    await vi.advanceTimersByTimeAsync(2000)
    await fake.handle.writeFile('new.txt', new TextEncoder().encode('one'))
    await vi.advanceTimersByTimeAsync(2000)
    await fake.handle.writeFile('new.txt', new TextEncoder().encode('longer'))
    await vi.advanceTimersByTimeAsync(2000)
    await fake.handle.rm('new.txt')
    await vi.advanceTimersByTimeAsync(2000)
    expect(events).toEqual([['rename', 'new.txt'], ['change', 'new.txt'], ['rename', 'new.txt']])
    watcher.close()
    const looks = fake.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.calls.length).toBe(looks)
  })

  it('is ENOENT for a pick that is gone', async () => {
    const { fs } = await loadShim('worker')
    expect(thrownBy(() => fs.watch('/orivon/picked/none/x'))).toMatchObject({ code: 'ENOENT', syscall: 'watch' })
  })
})

describe('fs.watch of a picked folder, recursive', () => {
  async function watched (arrange: (fake: ReturnType<typeof createFakeDirectoryHandle>) => Promise<void>, wrap?: (handle: ReturnType<typeof createFakeDirectoryHandle>['handle']) => ReturnType<typeof createFakeDirectoryHandle>['handle']) {
    const { fs } = await loadShim('worker')
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const fake = createFakeDirectoryHandle()
    await arrange(fake)
    const folder = registerPickedDirectory(wrap === undefined ? fake.handle : wrap(fake.handle))
    vi.useFakeTimers()
    const events: Array<[string, unknown]> = []
    const watcher = fs.watch(folder, { recursive: true }, (kind, name) => { events.push([kind, name]) })
    return { fake, events, watcher }
  }

  const bytes = new TextEncoder().encode('x')

  it('makes at most 200 calls a look, and still hears a file among 1,500', async () => {
    const { fake, events, watcher } = await watched(async (made) => {
      for (let i = 0; i < 1500; i++) await made.handle.writeFile(`f${String(i)}`, bytes)
    })
    await vi.advanceTimersByTimeAsync(2000)
    for (let look = 0; look < 10; look++) {
      const before = fake.calls.length
      await vi.advanceTimersByTimeAsync(2000)
      expect(fake.calls.length - before).toBeLessThanOrEqual(200)
    }
    await fake.handle.writeFile('f700', new TextEncoder().encode('longer'))
    await fake.handle.writeFile('new', bytes)
    await vi.advanceTimersByTimeAsync(2000 * 20)
    expect(events).toContainEqual(['change', 'f700'])
    expect(events).toContainEqual(['rename', 'new'])
    expect(events).toHaveLength(2)
    watcher.close()
  })

  it('tells nothing removed for a look that is refused', async () => {
    let refuse = false
    const { events, watcher } = await watched(async (made) => {
      await made.handle.mkdir('d')
      await made.handle.writeFile('d/x', bytes)
    }, (handle) => ({
      ...handle,
      stat: async (path) => { if (refuse) throw Object.assign(new Error('refused'), { code: 'limit' }); return await handle.stat(path) },
      readdir: (async (path?: string) => { if (refuse) throw Object.assign(new Error('refused'), { code: 'limit' }); return await handle.readdir(path) }) as DirectoryHandle['readdir']
    }))
    await vi.advanceTimersByTimeAsync(4000)
    refuse = true
    await vi.advanceTimersByTimeAsync(4000)
    refuse = false
    await vi.advanceTimersByTimeAsync(4000)
    expect(events).toEqual([])
    watcher.close()
  })

  it('does not walk a link back to a folder it is in', async () => {
    const link = (path?: string): string | undefined => path === undefined ? undefined : path.split('/').filter((part) => part !== 'self').join('/') || undefined
    const { fake, events, watcher } = await watched(async (made) => { await made.handle.writeFile('a', bytes) }, (handle) => ({
      ...handle,
      stat: async (path) => await handle.stat(link(path)),
      readdir: (async (path?: string) => [...await handle.readdir(link(path)), 'self']) as unknown as DirectoryHandle['readdir']
    }))
    await vi.advanceTimersByTimeAsync(10_000)
    const before = fake.calls.length
    await vi.advanceTimersByTimeAsync(2000)
    expect(fake.calls.length - before).toBeLessThan(10)
    expect(events).toEqual([])
    watcher.close()
  })
})
