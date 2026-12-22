// fs.watch in a folder the person picked: another program's writes, which no notice carries, are found by looking.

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
    const folder = registerPickedDirectory(fake.handle, 'docs')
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
