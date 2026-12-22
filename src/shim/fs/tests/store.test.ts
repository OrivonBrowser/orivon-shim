// The one store of links, set times and modes (fs/records.ts, fs/link-store.ts) over a real directory: what a second realm
// (another module instance, as a reload, a Worker or another tab is) reads of it, what a channel tells it, and the same
// steps on Node's own fs beside.

import nodeFs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

let disk: RealDiskFs | undefined
const nodeDirs: string[] = []

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.unstubAllGlobals()
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  for (const dir of nodeDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function load (): Promise<Fs> {
  disk = await createRealDiskFs()
  ;(globalThis as GlobalWithOrivon).orivon = { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as Orivon
  return await import('../fs.js')
}

/** Another realm over the same disk: a page reload, a thread or another tab. */
async function another (): Promise<Fs> {
  vi.resetModules()
  return await import('../fs.js')
}

/** Notices are delivered on a later turn. */
const delivered = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 50)) }

function nodeDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-store-'))
  nodeDirs.push(dir)
  return dir
}

const mode = (stats: { mode: number }): number => stats.mode & 0o7777

describe('times and modes outlive the realm', () => {
  it('a fresh realm reads the times a utimes set and the mode a chmod set, synchronously or not', async () => {
    const fs = await load()
    await fs.promises.writeFile('a.sh', 'echo')
    await fs.promises.chmod('a.sh', 0o750)
    await fs.promises.utimes('a.sh', 1_600_000_000, 1_500_000_000)
    const later = await another()
    for (const stats of [await later.promises.stat('a.sh'), later.statSync('a.sh') as never]) {
      expect(mode(stats)).toBe(0o750)
      expect(stats).toMatchObject({ atimeMs: 1_600_000_000_000, mtimeMs: 1_500_000_000_000, uid: 1000, gid: 1000 })
    }
  })

  it('a realm that had read a path hears what another changes', async () => {
    const first = await load()
    await first.promises.writeFile('a', 'x')
    await first.promises.stat('a')
    const second = await another()
    await second.promises.stat('a')
    await second.promises.utimes('a', 100, 100)
    await second.promises.chmod('a', 0o600)
    await delivered()
    const seen = await first.promises.stat('a')
    expect([mode(seen), seen.mtimeMs]).toEqual([0o600, 100_000])
  })

  it('a write gives the file the host\'s times again and keeps its mode and birth time', async () => {
    const fs = await load()
    await fs.promises.writeFile('a', 'x')
    await fs.promises.chmod('a', 0o700)
    await fs.promises.utimes('a', 100, 100)
    const born = (await fs.promises.stat('a')).birthtimeMs
    await fs.promises.writeFile('a', 'longer')
    const after = await fs.promises.stat('a')
    expect(after.mtimeMs).toBeGreaterThan(1_000_000_000_000)
    expect([mode(after), after.birthtimeMs]).toEqual([0o700, born])
  })

  it('a removal and a rename take the records of what they remove and move, those inside a folder too', async () => {
    const fs = await load()
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('d/a', 'x')
    await fs.promises.chmod('d/a', 0o711)
    const second = await another()
    await second.promises.rename('d', 'e')
    expect(mode(await second.promises.stat('e/a'))).toBe(0o711)
    await second.promises.rm('e', { recursive: true })
    await second.promises.mkdir('e')
    await second.promises.writeFile('e/a', 'x')
    expect(mode(await second.promises.stat('e/a'))).toBe(0o644)
    expect(mode(await (await another()).promises.stat('e/a'))).toBe(0o644)
  })
})

describe('the mode a file or folder is made with, and a copy\'s', () => {
  // Windows keeps no mode but read-only.
  it.skipIf(process.platform === 'win32')('is kept less the umask, as Node keeps it', async () => {
    const fs = await load()
    const node = nodeDir()
    const umask = process.umask()
    const run = (real: typeof nodeFs, at: (name: string) => string): unknown => {
      real.writeFileSync(at('w'), 'x', { mode: 0o755 })
      real.appendFileSync(at('a'), 'x', { mode: 0o600 })
      real.closeSync(real.openSync(at('o'), 'w', 0o700))
      real.mkdirSync(at('d/e'), { recursive: true, mode: 0o700 })
      real.copyFileSync(at('w'), at('c'))
      return ['w', 'a', 'o', 'd', 'd/e', 'c'].map((name) => mode(real.statSync(at(name))))
    }
    const ours = run(fs as unknown as typeof nodeFs, (name) => name)
    expect(ours).toEqual(run(nodeFs, (name) => join(node, name)))
    expect(process.umask()).toBe(umask)
  })

  it('the descriptor forms keep what chmod set', async () => {
    const fs = await load()
    const handle = await fs.promises.open('h', 'w')
    await handle.chmod(0o500)
    expect(mode(await handle.stat())).toBe(0o500)
    await handle.close()
  })
})

describe('utimes to now', () => {
  it('moves a folder\'s time on the disk too, a file\'s never, and stat answers exactly the time set', async () => {
    const fs = await load()
    await fs.promises.mkdir('lock')
    await fs.promises.writeFile('f', 'abc')
    for (const path of ['lock', 'f']) {
      const real = join(disk!.root, path)
      nodeFs.utimesSync(real, 100, 100)
      const at = new Date(Math.floor(Date.now() / 1000) * 1000 + 5)
      await fs.promises.utimes(path, at, at)
      // A file's time cannot be moved on the disk without writing its bytes (touch.ts), so it stays where it was.
      const onDisk = nodeFs.statSync(real).mtimeMs
      if (path === 'lock') expect(Math.abs(onDisk - Date.now())).toBeLessThan(10_000)
      else expect(onDisk).toBe(100_000)
      expect((await fs.promises.stat(path)).mtime.getTime()).toBe(at.getTime())
      expect((await (await another()).promises.stat(path)).mtime.getTime()).toBe(at.getTime())
    }
    expect(await fs.promises.readdir('lock')).toEqual([])
    expect(await fs.promises.readFile('f', 'utf8')).toBe('abc')
  })
})

describe('a link another realm made', () => {
  it('is read as a link without a stat first, and a path through a linked folder is found', async () => {
    const fs = await load()
    await fs.promises.mkdir('real')
    await fs.promises.writeFile('real/log', 'lines')
    await fs.promises.readdir('real')
    const second = await another()
    await second.promises.symlink('real', 'current')
    await delivered()
    expect(await fs.promises.readFile('current/log', 'utf8')).toBe('lines')
    expect(fs.readFileSync('current/log', 'utf8')).toBe('lines')
  })

  it('is found by the call that meets it, with no notice: an empty read and ENOTDIR read the store again', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const fs = await load()
    await fs.promises.writeFile('log', 'lines')
    await fs.promises.mkdir('real')
    await fs.promises.writeFile('real/inner', 'in')
    await fs.promises.readdir('real')
    const second = await another()
    await second.promises.symlink('log', 'current.log')
    await second.promises.symlink('real', 'linked')
    expect(await fs.promises.readFile('current.log', 'utf8')).toBe('lines')
    expect(await fs.promises.readFile('linked/inner', 'utf8')).toBe('in')
  })

  it('is found by the synchronous read and listing too', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const fs = await load()
    fs.writeFileSync('log', 'lines')
    fs.mkdirSync('real')
    fs.writeFileSync('real/inner', 'in')
    const second = await another()
    second.symlinkSync('log', 'current.log')
    second.symlinkSync('real', 'linked')
    expect(fs.readFileSync('current.log', 'utf8')).toBe('lines')
    expect(fs.readdirSync('linked')).toEqual(['inner'])
  })
})
