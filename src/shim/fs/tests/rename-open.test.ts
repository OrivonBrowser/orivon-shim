// A rename past files the app holds open, on the system the page says it runs on: Linux moves them, Windows refuses, and
// there the shim moves the open file aside or gives a folder's files back first. The answers are Node's on Linux either way.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { windowsRules } from '../../tests/support/windows-host.js'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'
import { loadShim, rejectionOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  vi.unstubAllGlobals()
  await unloadShim()
})

async function on (system: 'Linux x86_64' | 'Win32', twin?: 'worker' | 'page') {
  vi.stubGlobal('navigator', { platform: system })
  const loaded = await loadShim(twin)
  const { orivon } = globalThis as unknown as { orivon: { fs: Parameters<typeof windowsRules>[0], [SYNCHRONOUS]?: { fs: Parameters<typeof windowsRules>[1] } } }
  const rules = system === 'Win32' ? windowsRules(orivon.fs, orivon[SYNCHRONOUS]?.fs) : undefined
  return { ...loaded, rules }
}

const text = async (handle: { read: (b: Uint8Array, o: number, l: number, p: number) => Promise<{ bytesRead: number }> }): Promise<string> => {
  const bytes = new Uint8Array(32)
  const { bytesRead } = await handle.read(bytes, 0, 32, 0)
  return new TextDecoder().decode(bytes.subarray(0, bytesRead))
}

describe.each(['Linux x86_64', 'Win32'] as const)('rename with files open, on %s', (system) => {
  // A Windows disk under the Linux case would refuse what the case says Linux does.
  const hostCannot = system === 'Linux x86_64' && process.platform === 'win32'

  it.skipIf(hostCannot)('moves a folder with an open file in it, and the file is still the one read and written', async () => {
    const { fs, rules } = await on(system)
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('d/f', 'one')
    const handle = await fs.promises.open('d/f', 'r+')
    await fs.promises.rename('d', 'e')
    await handle.write('two', 0)
    expect(await text(handle)).toBe('two')
    expect(await fs.promises.readFile('e/f', 'utf8')).toBe('two')
    await handle.close()
    expect(rules?.heldOpen() ?? []).toEqual([])
  })

  it.skipIf(hostCannot)('renames a file onto an open one, which the open descriptor still reads', async () => {
    const { fs } = await on(system)
    await fs.promises.writeFile('old', 'old bytes')
    await fs.promises.writeFile('new', 'new bytes')
    const handle = await fs.promises.open('old', 'r')
    await fs.promises.rename('new', 'old')
    expect(await fs.promises.readFile('old', 'utf8')).toBe('new bytes')
    expect(await text(handle)).toBe('old bytes')
    expect(await fs.promises.readdir('.')).toEqual(['old'])
    await handle.close()
  })

  it.skipIf(hostCannot)('opens a file made with w again without emptying it', async () => {
    const { fs } = await on(system)
    await fs.promises.mkdir('d')
    const handle = await fs.promises.open('d/f', 'w+')
    await handle.write('kept', 0)
    await fs.promises.rename('d', 'e')
    expect(await text(handle)).toBe('kept')
    await handle.close()
  })

  it.skipIf(hostCannot)('renameSync renames a file onto an open one, however it was opened', async () => {
    const { fs, rules } = await on(system, 'worker')
    for (const open of ['open', 'openSync'] as const) {
      fs.writeFileSync('old', 'old bytes')
      fs.writeFileSync('new', 'new bytes')
      const handle = open === 'open' ? await fs.promises.open('old', 'r') : undefined
      const fd = handle?.fd ?? fs.openSync('old', 'r')
      fs.renameSync('new', 'old')
      expect(fs.readFileSync('old', 'utf8')).toBe('new bytes')
      const bytes = new Uint8Array(32)
      expect(new TextDecoder().decode(bytes.subarray(0, fs.readSync(fd, bytes, 0, 32, 0)))).toBe('old bytes')
      expect(fs.readdirSync('.')).toEqual(['old'])
      if (handle === undefined) fs.closeSync(fd)
      else await handle.close()
    }
    expect(rules?.heldOpen() ?? []).toEqual([])
  })

  it('does the same in a picked folder', async () => {
    const { fs } = await on(system)
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const fake = createFakeDirectoryHandle()
    fake.put('old', 'old bytes')
    fake.put('new', 'new bytes')
    if (system === 'Win32') windowsRules(fake.handle)
    const folder = registerPickedDirectory(fake.handle)
    const handle = await fs.promises.open(`${folder}/old`, 'r')
    await fs.promises.rename(`${folder}/new`, `${folder}/old`)
    expect(new TextDecoder().decode(fake.bytes('old'))).toBe('new bytes')
    await handle.close()
  })
})

it('passes on a refusal that no open file explains', async () => {
  const { fs } = await on('Win32')
  await fs.promises.writeFile('a', 'a')
  const files = (globalThis as unknown as { orivon: { fs: { rename: unknown } } }).orivon.fs
  files.rename = async () => { throw Object.assign(new Error('the filesystem operation failed'), { code: 'denied', platformCode: 'EACCES' }) }
  expect(await rejectionOf(async () => { await fs.promises.rename('a', 'b') })).toMatchObject({ code: 'denied' })
})

it('leaves the open file whole under its name where renameSync cannot take it', async () => {
  const { fs } = await on('Win32', 'worker')
  fs.writeFileSync('old', 'old bytes')
  fs.writeFileSync('new', 'new bytes')
  const fd = fs.openSync('old', 'r')
  const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: { rename: (from: string, to: string) => void } }> }).orivon[SYNCHRONOUS]!.fs
  const rename = twin.rename.bind(twin)
  twin.rename = (from, to) => {
    if (from === 'new') throw Object.assign(new Error('the filesystem operation failed'), { code: 'denied', platformCode: 'EPERM' })
    rename(from, to)
  }
  expect(thrownBy(() => { fs.renameSync('new', 'old') })).toMatchObject({ code: 'denied', syscall: 'rename', path: 'new', dest: 'old' })
  expect(fs.readdirSync('.')).toEqual(['new', 'old'])
  expect(fs.readFileSync('old', 'utf8')).toBe('old bytes')
  fs.closeSync(fd)
})

describe('renameSync onto a file that somebody else has open on Windows', () => {
  async function refusing (times: number) {
    const { fs } = await on('Win32', 'worker')
    fs.writeFileSync('old', 'old bytes')
    fs.writeFileSync('new', 'new bytes')
    const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: { rename: (from: string, to: string) => void } }> }).orivon[SYNCHRONOUS]!.fs
    const rename = twin.rename.bind(twin)
    let refused = 0
    twin.rename = (from, to) => {
      // As the browser says it: no errno goes with a denial.
      if (to === 'old' && fs.existsSync('old') && refused < times) { refused++; throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' }) }
      rename(from, to)
    }
    return { fs, refused: () => refused }
  }

  it('is made again until that one is closed', async () => {
    const { fs, refused } = await refusing(3)
    fs.renameSync('new', 'old')
    expect(refused()).toBe(3)
    expect(fs.readFileSync('old', 'utf8')).toBe('new bytes')
    expect(fs.readdirSync('.')).toEqual(['old'])
  })

  it('moves it aside where it stays open', async () => {
    const { fs } = await refusing(Infinity)
    fs.renameSync('new', 'old')
    expect(fs.readFileSync('old', 'utf8')).toBe('new bytes')
    expect(fs.readdirSync('.')).toEqual(['old'])
  })

  /** `renameSync('new', 'old')` where somebody has `held`, and lets it go after `tries` refusals; every call after `steps` renames fails, as when the realm has ended. */
  async function held (what: ReadonlyArray<'new' | 'old'>, tries: number, steps = Infinity) {
    const { fs, disk } = await on('Win32', 'worker')
    fs.writeFileSync('old', 'old bytes')
    fs.writeFileSync('new', 'new bytes')
    const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: { rename: (from: string, to: string) => void } }> }).orivon[SYNCHRONOUS]!.fs
    const rename = twin.rename.bind(twin)
    let refused = 0
    const missing: boolean[] = []
    let made = 0
    twin.rename = (from, to) => {
      // The shim's own records are written by a rename too.
      if (from.startsWith('.orivon')) { rename(from, to); return }
      if (made++ >= steps) throw Object.assign(new Error('the realm has ended'), { name: 'OrivonError', code: 'closed' })
      if (refused < tries && ((from === 'new' && what.includes('new')) || (to === 'old' && from !== to && what.includes('old') && fs.existsSync('old')))) {
        refused++
        throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
      }
      rename(from, to)
      missing.push(!fs.existsSync('old'))
    }
    const failed = thrownBy(() => { fs.renameSync('new', 'old') })
    return { fs, root: disk.root, failed, missing: missing.filter(Boolean).length, over: made <= steps }
  }

  it.each([['the source', ['new']], ['both', ['new', 'old']]] as const)('leaves the file in its place there while somebody has %s', async (_, what) => {
    const { fs, failed, missing } = await held(what, 9)
    expect(failed).toBeUndefined()
    expect(missing).toBe(0)
    expect(fs.readFileSync('old', 'utf8')).toBe('new bytes')
    expect(fs.readdirSync('.')).toEqual(['old'])
  })

  it.each([['the source', ['new'], 0], ['the target', ['old'], 1], ['both', ['new', 'old'], 0]] as const)('leaves both files whole where the realm ends at any step and somebody has %s', async (_, what, between) => {
    let missing = 0
    for (let steps = 0, over = false; !over; steps++) {
      const found = await held(what, between === 1 ? Infinity : 7, steps)
      over = found.over
      // What is on the disk, the file moved aside included.
      const names = readdirSync(found.root).filter((name) => !name.startsWith('.orivon'))
      const at = (name: string): string => readFileSync(join(found.root, name), 'utf8')
      const texts = names.map(at)
      expect([...texts].sort()).toEqual(over ? ['new bytes'] : ['new bytes', 'old bytes'])
      if (!names.includes('old')) missing++
      if (names.includes('new')) expect(at('new')).toBe('new bytes')
      await unloadShim()
    }
    expect(missing).toBe(between)
  }, 120_000)
})
