// fs.watch and a file with several names (link()): a write through one name is heard by the watchers of that file under
// every one of its names, each with its own, and by a folder's watcher under the name written, as inotify reports it to Node.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

let disk: RealDiskFs | undefined
const open: Array<{ close: () => void }> = []

afterEach(async () => {
  for (const watcher of open.splice(0)) watcher.close()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

async function load (): Promise<Fs> {
  disk = await createRealDiskFs()
  ;(globalThis as GlobalWithOrivon).orivon = { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as unknown as Orivon
  return await import('../fs.js')
}

const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 50)) }

/** `one/a`, `one/b` and `two/c` are one file, `one/other` is not; watchers of each and of both folders. */
async function watched (fs: Fs): Promise<string[]> {
  fs.mkdirSync('one')
  fs.mkdirSync('two')
  fs.writeFileSync('one/a', 'x')
  fs.writeFileSync('one/other', 'x')
  fs.linkSync('one/a', 'one/b')
  fs.linkSync('one/a', 'two/c')
  const heard: string[] = []
  for (const path of ['one/a', 'one/b', 'two/c', 'one/other', 'one', 'two']) {
    open.push(fs.watch(path, (kind, filename) => { heard.push(`${path}:${kind}:${String(filename)}`) }))
  }
  await settled()
  heard.length = 0
  return heard
}

/** What Node tells the watchers above of a write through `name`. */
const changeThrough = (name: string): string[] => {
  const [folder, base] = name.split('/') as [string, string]
  return ['one/a:change:a', 'one/b:change:b', 'two/c:change:c', `${folder}:change:${base}`].sort()
}

describe('a write through one name of a hard link', () => {
  const routes: ReadonlyArray<readonly [string, string, (fs: Fs) => unknown]> = [
    ['writeFileSync', 'one/b', (fs) => { fs.writeFileSync('one/b', 'yy') }],
    ['writeFile', 'one/b', async (fs) => { await fs.promises.writeFile('one/b', 'yy') }],
    ['appendFileSync', 'two/c', (fs) => { fs.appendFileSync('two/c', 'z') }],
    ['appendFile', 'two/c', async (fs) => { await fs.promises.appendFile('two/c', 'z') }],
    ['writeSync on a descriptor', 'one/b', (fs) => { const fd = fs.openSync('one/b', 'r+'); fs.writeSync(fd, 'q'); fs.closeSync(fd) }],
    ['a FileHandle', 'one/b', async (fs) => { const handle = await fs.promises.open('one/b', 'r+'); await handle.write('q'); await handle.close() }],
    ['truncateSync', 'one/a', (fs) => { fs.truncateSync('one/a', 0) }],
    ['truncate', 'two/c', async (fs) => { await fs.promises.truncate('two/c', 0) }],
    ['copyFileSync over it', 'one/b', (fs) => { fs.copyFileSync('one/other', 'one/b') }],
    ['copyFile over it', 'one/b', async (fs) => { await fs.promises.copyFile('one/other', 'one/b') }]
  ]
  it.each(routes)('is heard after %s through %s', async (_name, used, run) => {
    const fs = await load()
    const heard = await watched(fs)
    await run(fs)
    await settled()
    expect([...new Set(heard)].sort()).toEqual(changeThrough(used))
  })

  it('reaches a watcher that was there before the second name', async () => {
    const fs = await load()
    fs.writeFileSync('a', 'x')
    const heard: string[] = []
    open.push(fs.watch('a', (kind, filename) => { heard.push(`${kind}:${String(filename)}`) }))
    fs.linkSync('a', 'b')
    fs.writeFileSync('b', 'yy')
    await vi.waitFor(() => { expect(heard).toContain('change:a') }, { timeout: 30_000 })
  })
})
