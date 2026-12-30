// Calls that meet one another at the names of a file: in one realm, and in two that have not told each other anything. Node
// answers most of these the same way whoever goes first, so the same steps run on Node's own fs beside the shim's.

import nodeFs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { loadShim, unloadShim, type Coded, type Fs, type ShimOnDisk } from './support/shim-on-disk.js'

afterEach(async () => {
  vi.unstubAllGlobals()
  await unloadShim()
})

type Real = typeof nodeFs
const outcomes = async (all: ReadonlyArray<Promise<unknown>>): Promise<string[]> =>
  (await Promise.allSettled(all)).map((one) => one.status === 'fulfilled' ? 'ok' : String((one.reason as Coded).code ?? one.reason))
const look = (fs: Real, path: string): string => { try { return fs.readFileSync(path, 'utf8') } catch (error) { return String((error as Coded).code) } }

/** The same steps on the shim's fs and on Node's, whose answers must be equal. */
async function asNode (run: (fs: Real, at: (name: string) => string) => Promise<unknown>, twin: 'worker' | 'page' | undefined): Promise<void> {
  const { fs } = await loadShim(twin)
  const folder = mkdtempSync(join(tmpdir(), 'orivon-links-'))
  try {
    expect(await run(fs as unknown as Real, (name) => name)).toEqual(await run(nodeFs, (name) => join(folder, name)))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

describe.each(['worker', 'page'] as const)('calls that meet at the names of a file, on the %s', (twin) => {
  it('many links of one file made at once all name its bytes', async () => {
    await asNode(async (fs, at) => {
      fs.writeFileSync(at('a'), 'bytes')
      const names = Array.from({ length: 10 }, (_, index) => `n${String(index)}`)
      const made = await outcomes(names.map(async (name) => { await fs.promises.link(at('a'), at(name)) }))
      return [made, look(fs, at('a')), names.map((name) => look(fs, at(name))), fs.statSync(at('a')).nlink]
    }, twin)
  })

  it('one of several links to one new name is made, the others are EEXIST and leave their files', async () => {
    await asNode(async (fs, at) => {
      const all = ['one', 'two', 'three', 'four']
      for (const name of all) fs.writeFileSync(at(name), 'four letters')
      const made = await outcomes(all.map(async (name) => { await fs.promises.link(at(name), at('lock')) }))
      return [made.sort(), look(fs, at('lock')), all.map((name) => fs.statSync(at(name)).nlink).sort(), all.map((name) => look(fs, at(name)))]
    }, twin)
  })

  it('one of two symbolic links to one new name is made and stays', async () => {
    await asNode(async (fs, at) => {
      const made = await outcomes([fs.promises.symlink('x', at('l')), fs.promises.symlink('y', at('l'))])
      return [made.sort(), fs.readlinkSync(at('l')).length]
    }, twin)
  })

  it('appends made while a name is linked, and while the other one goes, are all there', async () => {
    await asNode(async (fs, at) => {
      const append = async (name: string): Promise<void> => { for (let i = 0; i < 40; i += 1) await fs.promises.appendFile(at(name), String(i % 10)) }
      fs.writeFileSync(at('a'), 'old')
      await Promise.all([fs.promises.link(at('a'), at('b')), append('a')])
      const linked = [look(fs, at('a')), look(fs, at('b'))]
      await Promise.all([fs.promises.unlink(at('b')), append('a')])
      return [linked, look(fs, at('a'))]
    }, twin)
  })

  it('a read never finds the file missing or empty while names of it come and go', async () => {
    await asNode(async (fs, at) => {
      fs.writeFileSync(at('a'), 'old')
      const seen = new Set<string>()
      let done = false
      const links = (async () => {
        for (let i = 0; i < 20; i += 1) { await fs.promises.link(at('a'), at('b')); await fs.promises.unlink(at('b')) }
        done = true
      })()
      while (!done) seen.add(await fs.promises.readFile(at('a'), 'utf8').catch((error: Coded) => String(error.code)))
      await links
      return [...seen]
    }, twin)
  })

  it('a file open since before it was linked and renamed is the same file to fstat as to stat', async () => {
    await asNode(async (fs, at) => {
      fs.writeFileSync(at('a'), 'bytes')
      const fd = fs.openSync(at('a'), 'r+')
      const seen: unknown[] = []
      const compare = (name: string): void => { const [open, byPath] = [fs.fstatSync(fd), fs.statSync(at(name))]; seen.push([open.nlink, open.ino === byPath.ino]) }
      fs.linkSync(at('a'), at('b'))
      compare('b')
      fs.renameSync(at('b'), at('c'))
      compare('c')
      fs.unlinkSync(at('a'))
      compare('c')
      fs.writeSync(fd, 'BYTES', 0)
      fs.closeSync(fd)
      return [seen, look(fs, at('c'))]
    }, twin)
  })
})

/** Two realms of one site that hear nothing from each other: each knows what it asks. Both have looked at a file. */
async function twoRealms (): Promise<{ one: Fs, other: Fs, third: () => Promise<Fs>, disk: ShimOnDisk['disk'], sync: Record<string, (...args: string[]) => unknown> }> {
  vi.stubGlobal('BroadcastChannel', undefined)
  const { fs: one, disk } = await loadShim('worker')
  const third = async (): Promise<Fs> => { vi.resetModules(); return await import('../fs.js') }
  const other = await third()
  one.writeFileSync('seed', '1')
  other.statSync('seed')
  const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: Record<string, (...args: string[]) => unknown> }> }).orivon[Symbol.for('orivon.synchronous')]
  return { one, other, third, disk, sync: (twin as { fs: Record<string, (...args: string[]) => unknown> }).fs }
}
const text = (fs: Fs, path: string): string => look(fs as unknown as Real, path)
const hiddenFiles = (disk: ShimOnDisk['disk']): string[] => readdirSync(join(disk.root, '.orivon-shim-links')).filter((name) => name.startsWith('h'))

describe('two realms that have not told each other', () => {
  it('link one source at once: every name has the bytes', async () => {
    const { one, other, third } = await twoRealms()
    for (let i = 0; i < 10; i += 1) {
      const [a, b, c] = [`a${String(i)}`, `b${String(i)}`, `c${String(i)}`]
      one.writeFileSync(a, 'bytes')
      expect(await outcomes([one.promises.link(a, b), other.promises.link(a, c)])).toEqual(['ok', 'ok'])
      for (const fs of [one, other]) expect([text(fs, a), text(fs, b), text(fs, c), fs.statSync(a)?.nlink]).toEqual(['bytes', 'bytes', 'bytes', 3])
    }
    expect(text(await third(), 'c3')).toBe('bytes')
  })

  it('link one source, one of them in the middle of its change when the other begins: it waits for the first', async () => {
    const { one, other, sync, third } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    const rename = sync['rename'] as (...args: string[]) => unknown
    let second: Promise<unknown> | undefined
    sync['rename'] = (from, to) => {
      if (from === 'a' && second === undefined) second = one.promises.link('a', 'b')
      return rename(from as string, to as string)
    }
    other.linkSync('a', 'c')
    await second
    const fresh = await third()
    for (const fs of [one, other, fresh]) expect([text(fs, 'a'), text(fs, 'b'), text(fs, 'c')]).toEqual(['bytes', 'bytes', 'bytes'])
  })

  it('claim one name with files that are empty, a lock made by link: one has it each time', async () => {
    const { one, other } = await twoRealms()
    for (let i = 0; i < 20; i += 1) {
      const [mine, theirs, lock] = [`mine${String(i)}`, `theirs${String(i)}`, `lock${String(i)}`]
      one.writeFileSync(mine, '')
      other.writeFileSync(theirs, '')
      expect((await outcomes([one.promises.link(mine, lock), other.promises.link(theirs, lock)])).sort()).toEqual(['EEXIST', 'ok'])
    }
  })

  it('an append, a write and a removal by the one that does not know of the link reach the file it is', async () => {
    const { one, other, third } = await twoRealms()
    // Both know that the site has a hard link, and of no other.
    one.linkSync('seed', 'seed2')
    other.statSync('seed2')
    one.writeFileSync('a', 'old')
    one.linkSync('a', 'b')
    other.appendFileSync('a', '+more')
    expect([text(one, 'a'), text(one, 'b'), text(other, 'a')]).toEqual(['old+more', 'old+more', 'old+more'])
    other.writeFileSync('b', 'whole')
    expect([text(one, 'a'), text(other, 'a')]).toEqual(['whole', 'whole'])
    other.unlinkSync('b')
    const fresh = await third()
    expect([one.existsSync('b'), fresh.existsSync('b'), fresh.statSync('a')?.nlink, text(fresh, 'a')]).toEqual([false, false, 1, 'whole'])
  })

  it('a read and a write by the one that does not know the other name has gone', async () => {
    const { one, other } = await twoRealms()
    one.writeFileSync('a', 'old')
    one.linkSync('a', 'b')
    expect([text(other, 'a'), text(other, 'b')]).toEqual(['old', 'old'])
    one.unlinkSync('b')
    expect(text(other, 'a')).toBe('old')
    other.writeFileSync('a', 'new')
    expect([text(one, 'a'), text(other, 'a'), text(other, 'b')]).toEqual(['new', 'new', 'ENOENT'])
  })

  it('a whole write too long to be a change of the store, to a name whose link and rename the writer did not know of goes to the file it was a name of', async () => {
    const { one, other, sync } = await twoRealms()
    one.linkSync('seed', 'seed2')
    other.statSync('seed2')
    one.writeFileSync('a', 'old')
    one.linkSync('a', 'b')
    const write = sync['writeFile'] as (path: string, data: string) => unknown
    sync['writeFile'] = (path, data) => {
      write(path as string, data as string)
      if (path !== 'a') return
      sync['writeFile'] = write as (...args: string[]) => unknown
      one.renameSync('a', 'c')
    }
    const long = 'new'.repeat(3 * 1024 * 1024)
    other.writeFileSync('a', long)
    expect([one, other].map((fs) => ['a', 'b', 'c'].map((name) => text(fs, name).replace(long, 'new')))).toEqual([['ENOENT', 'new', 'new'], ['ENOENT', 'new', 'new']])
  })

  it.each(['worker', undefined] as const)('a file linked while it is written whole, with another change before the writer looks again, is one file still (%s)', async (twin) => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const { fs: one } = await loadShim(twin)
    vi.resetModules()
    const other = await import('../fs.js')
    for (const [name, bytes] of [['seed', '1'], ['w', 'old']] as const) await one.promises.writeFile(name, bytes)
    await one.promises.link('seed', 'seed2')
    await other.promises.readFile('seed2')
    const { fs } = (globalThis as unknown as { orivon: { fs: Record<string, (...args: unknown[]) => Promise<unknown>> } }).orivon
    const write = fs['writeFile'] as (...args: unknown[]) => Promise<unknown>
    let linking: Promise<unknown> | undefined
    fs['writeFile'] = async (path, data) => {
      if (path !== 'w' || linking !== undefined) return await write(path, data)
      let linked = false
      linking = other.promises.link('w', 'x').then(() => { linked = true })
      await Promise.race([linking, new Promise((resolve) => setTimeout(resolve, 150))])
      await write(path, data)
      // What it wrote is in the name's own file: another link of that one would take the bytes along and leave the first name the old.
      if (linked) await other.promises.link('w', 'y')
    }
    await one.promises.writeFile('w', 'new')
    await (linking ?? other.promises.link('w', 'x'))
    if (!await other.promises.access('y').then(() => true, () => false)) await other.promises.link('w', 'y')
    const read = async (name: string): Promise<string> => await one.promises.readFile(name, 'utf8') as string
    expect([await read('w'), await read('x'), await read('y'), (await one.promises.stat('w'))?.nlink]).toEqual(['new', 'new', 'new', 3])
  })

  it('what a page wrote through an open file reaches the file another tab links, or removes the other name of, meanwhile', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const { fs: page } = await loadShim('page')
    vi.resetModules()
    const tab = await import('../fs.js')
    page.writeFileSync('a', 'old text')
    page.writeFileSync('p', 'plain')
    page.linkSync('a', 'b')
    for (const [name, change] of [['p', () => { tab.linkSync('p', 'c') }], ['b', () => { tab.unlinkSync('a') }]] as const) {
      const fd = page.openSync(name, 'r+')
      page.writeSync(fd, 'NEW', 0)
      change()
      page.closeSync(fd)
    }
    for (const fs of [page, tab]) expect(['p', 'c', 'a', 'b'].map((name) => text(fs, name))).toEqual(['NEWin', 'NEWin', 'ENOENT', 'NEW text'])
    page.truncateSync('p', 3)
    page.copyFileSync('b', 'c')
    expect([text(tab, 'p'), text(tab, 'c'), tab.statSync('c')?.nlink]).toEqual(['NEW text', 'NEW text', 2])
  })

  it('an empty file opened as a name, renamed before it is looked at again, is not the file that is written', async () => {
    const { one, other, sync } = await twoRealms()
    one.linkSync('seed', 'seed2')
    other.statSync('seed2')
    one.writeFileSync('a', 'old')
    one.linkSync('a', 'b')
    const open = sync['open'] as (...args: string[]) => unknown
    sync['open'] = (path, flags) => {
      const handle = open(path as string, flags as string)
      if (path === 'a') {
        sync['open'] = open
        one.renameSync('a', 'c')
      }
      return handle
    }
    expect(() => other.openSync('a', 'r+')).toThrow('ENOENT')
    expect([text(one, 'b'), text(one, 'c'), text(other, 'c')]).toEqual(['old', 'old', 'old'])
  })

  it('rm -r by the one that knows no link in the folder leaves no entry and no hidden file', async () => {
    const { one, other, disk } = await twoRealms()
    one.linkSync('seed', 'seed2')
    other.statSync('seed2')
    one.mkdirSync('d')
    one.writeFileSync('d/a', 'bytes')
    one.linkSync('d/a', 'd/b')
    one.symlinkSync('a', 'd/s')
    other.rmSync('d', { recursive: true })
    expect(hiddenFiles(disk)).toHaveLength(1)
    expect(readdirSync(join(disk.root, '.orivon-shim-links')).filter((name) => /^[0-9a-f]{16}/.test(name))).toHaveLength(2)
    one.mkdirSync('d')
    one.writeFileSync('d/a', '')
    expect([one.lstatSync('d/a')?.nlink, text(one, 'd/a')]).toEqual([1, ''])
  })

  it('a change a realm made by path before it was told of the site\'s first hard link is put right once it is told', async () => {
    const { fs: one } = await loadShim('worker')
    vi.resetModules()
    const other = await import('../fs.js')
    one.writeFileSync('a', 'old')
    one.writeFileSync('r', 'gone')
    other.statSync('a')
    one.linkSync('a', 'b')
    one.linkSync('r', 'r2')
    // In the same turn as the links: no notice can have arrived.
    other.appendFileSync('a', '+more')
    other.unlinkSync('r2')
    await expect.poll(() => [text(one, 'a'), text(one, 'b'), one.existsSync('r2'), one.statSync('r')?.nlink]).toEqual(['old+more', 'old+more', false, 1])
  })

  it('a folder with names in it that a realm moved or removed before it was told of the first hard link is put right as well', async () => {
    const { fs: one } = await loadShim('worker')
    vi.resetModules()
    const other = await import('../fs.js')
    for (const folder of ['m', 'r']) {
      one.mkdirSync(folder)
      one.writeFileSync(`${folder}/in`, `text of ${folder}`)
    }
    other.statSync('m')
    for (const folder of ['m', 'r']) one.linkSync(`${folder}/in`, `${folder}-out`)
    other.renameSync('m', 'n')
    other.rmSync('r', { recursive: true })
    await expect.poll(() => [text(one, 'n/in'), text(one, 'm-out'), one.statSync('m-out')?.nlink, text(one, 'r-out'), one.statSync('r-out')?.nlink, one.existsSync('m/in'), one.existsSync('r/in')])
      .toEqual(['text of m', 'text of m', 2, 'text of r', 1, false, false])
  })

  // A Worker in synchronous code hears nothing: each answer from the realm that serves it says whether names share bytes (STORE_SHARED).
  it.each<[string, (fs: Fs) => unknown, readonly unknown[]]>([
    ['opens it to patch it', (fs) => { const fd = fs.openSync('d/a', 'r+'); fs.writeSync(fd, 'OLD', 0); fs.closeSync(fd) }, ['OLD text', 'OLD text', 2]],
    ['appends to it', (fs) => { fs.appendFileSync('d/a', '+more') }, ['old text+more', 'old text+more', 2]],
    ['writes it whole', (fs) => { fs.writeFileSync('d/a', 'new') }, ['new', 'new', 2]],
    ['reads it', (fs) => fs.readFileSync('d/a', 'utf8'), ['old text', 'old text', 2, 'old text']],
    ['removes it', (fs) => { fs.unlinkSync('d/a') }, ['ENOENT', 'old text', 1]],
    ['renames it', (fs) => { fs.renameSync('d/a', 'd/c'); return look(fs as unknown as Real, 'd/c') }, ['ENOENT', 'old text', 2, 'old text']],
    ['removes its folder', (fs) => { fs.rmSync('d', { recursive: true }) }, ['ENOENT', 'old text', 1]],
    ['renames its folder', (fs) => { fs.renameSync('d', 'e'); return look(fs as unknown as Real, 'e/a') }, ['ENOENT', 'old text', 2, 'old text']]
  ])('a realm that is told of the first hard link by the answer to its own call, which %s', async (_what, act, wanted) => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const { fs: one, disk } = await loadShim('worker')
    vi.resetModules()
    const other = await import('../fs.js')
    one.mkdirSync('d')
    one.writeFileSync('d/a', 'old text')
    expect(text(other, 'd/a')).toBe('old text')
    one.linkSync('d/a', 'b')
    let answered = false
    const { orivon } = globalThis as unknown as { orivon: Record<symbol, unknown> }
    Object.defineProperty(orivon, Symbol.for('orivon.storeShared'), { configurable: true, get: () => answered })
    const twin = orivon[Symbol.for('orivon.synchronous')] as { fs: Record<string, (...args: unknown[]) => unknown> }
    const { fs } = twin
    twin.fs = Object.fromEntries(Object.entries(fs).map(([name, member]) => [name, (...args: unknown[]) => { try { return member(...args) } finally { answered = true } }]))
    const came = act(other)
    twin.fs = fs
    expect([text(one, 'd/a'), text(one, 'b'), one.statSync('b')?.nlink, ...(came === undefined ? [] : [came])]).toEqual(wanted)
    expect(hiddenFiles(disk)).toHaveLength(wanted[2] === 1 ? 0 : 1)
  })
})

describe('the token of the store', () => {
  const LOCK = '.orivon-shim-links/lock'

  it('a holder that is alive but slow is waited for, and one that is dead is taken over from', async () => {
    const { one, other, disk } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('a', 'b')
    const { linkTiming } = await import('../link-lock.js')
    const [stale, look] = [linkTiming.stale, linkTiming.look]
    Object.assign(linkTiming, { stale: 400, look: 20 })
    const orivon = disk.orivon as Orivon
    await orivon.fs.rename(`${LOCK}/free`, `${LOCK}/held-aa-0`)
    let done = false
    const linking = other.promises.link('a', 'c').then(() => { done = true })
    // Each new name of the token says its holder is alive.
    for (let turn = 1; turn < 8; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      await orivon.fs.rename(`${LOCK}/held-aa-${String(turn - 1)}`, `${LOCK}/held-aa-${String(turn)}`)
      expect(done).toBe(false)
    }
    await linking
    Object.assign(linkTiming, { stale, look })
    expect([other.statSync('a')?.nlink, readdirSync(join(disk.root, LOCK))]).toEqual([3, ['free']])
  })

  it('a folder that has none, as one copied while the token changed its name, is given one, and the site goes on', async () => {
    const { one, other, disk } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('a', 'b')
    const { linkTiming } = await import('../link-lock.js')
    const before = { ...linkTiming }
    Object.assign(linkTiming, { stale: 60, look: 5, wait: 2000 })
    try {
      const orivon = disk.orivon as Orivon
      await orivon.fs.rm(`${LOCK}/free`)
      // Several at once: one of them makes it.
      await Promise.all([other.promises.link('a', 'c'), other.promises.link('b', 'd'), other.promises.readFile('b', 'utf8').then((text) => { expect(text).toBe('bytes') })])
      expect([one.statSync('a')?.nlink, one.readFileSync('d', 'utf8'), readdirSync(join(disk.root, LOCK))]).toEqual([4, 'bytes', ['free']])
      await orivon.fs.rm(`${LOCK}/free`)
      one.linkSync('a', 'e')
      expect([other.statSync('e')?.nlink, readdirSync(join(disk.root, LOCK))]).toEqual([5, ['free']])
      expect(readdirSync(join(disk.root, '.orivon-shim-links')).filter((name) => name.startsWith('t'))).toEqual([])
    } finally { Object.assign(linkTiming, before) }
  })

  it.each(['link', 'symlink'] as const)('a %s whose token goes to another realm as it takes it waits for it again', async (call) => {
    const { one, other, disk, sync } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('a', 'b')
    const rename = sync['rename'] as (from: string, to: string) => unknown
    let taken = 0
    // Windows grants two renames of one file at the same moment: the second takes it from the name the first gave it.
    sync['rename'] = (from: string, to: string) => {
      rename(from, to)
      if (from !== `${LOCK}/free` || taken++ > 0) return
      rename(to, `${LOCK}/held-other-0`)
      setTimeout(() => { rename(`${LOCK}/held-other-0`, `${LOCK}/free`) }, 20)
    }
    await other.promises[call]('a', 'c')
    expect([taken > 1, text(other, 'c'), readdirSync(join(disk.root, LOCK))]).toEqual([true, 'bytes', ['free']])
  })

  // The store starts its history again after a dead holder: what became a name and ceased to be one before that is in no list.
  const forgets = (root: string): void => {
    const free = join(root, LOCK, 'free')
    writeFileSync(free, JSON.stringify({ ...JSON.parse(readFileSync(free, 'utf8')), gen: 'another', log: [] }))
  }

  it('a read that met a name\'s empty file is made again where the store started its history again', async () => {
    const { one, other, disk } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('a', 'b')
    one.writeFileSync('x', 'before')
    other.statSync('b')
    const host = (globalThis as unknown as { orivon: { fs: { readFileSync: (path: string) => Uint8Array } } }).orivon.fs
    const real = host.readFileSync
    let met = 0
    // While the read is on its way `x` becomes a name of the file of `a` and `b`, and then the only one, which holds the bytes itself.
    host.readFileSync = (path) => {
      if (path !== 'x' || met++ > 0) return real(path)
      one.unlinkSync('x')
      one.linkSync('a', 'x')
      const answer = real(path)
      one.unlinkSync('a')
      one.unlinkSync('b')
      forgets(disk.root)
      return answer
    }
    expect([other.readFileSync('x', 'utf8'), met]).toEqual(['bytes', 2])
  })

  it('a long write that went to a name\'s empty file is made again where the store started its history again', async () => {
    const { one, other, disk, sync } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('a', 'b')
    one.writeFileSync('x', 'before')
    other.statSync('b')
    const [write, rename] = [sync['writeFile'], sync['rename']] as Array<(...args: unknown[]) => unknown>
    let met = 0
    // The bytes go to `x` while it is one of three names, just before those of `a` and `b` are put back under it as the last one.
    sync['writeFile'] = (...args: unknown[]) => {
      if (args[0] !== 'x' || met++ > 0) return write?.(...args)
      one.unlinkSync('x')
      one.linkSync('a', 'x')
      sync['rename'] = (...paths: unknown[]) => {
        if (paths[1] === 'x') write?.(...args)
        return rename?.(...paths)
      }
      one.unlinkSync('a')
      one.unlinkSync('b')
      sync['rename'] = rename as (...args: string[]) => unknown
      forgets(disk.root)
      return undefined
    }
    // Over the size a write is made under the token with.
    other.writeFileSync('x', 'z'.repeat(9 * 1024 * 1024))
    const held = String(other.readFileSync('x', 'utf8'))
    expect([held.length, held.slice(0, 5), met]).toEqual([9 * 1024 * 1024, 'zzzzz', 2])
  })

  it('a state a holder wrote after it was taken over from is no second token', async () => {
    const { one, other, disk } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('a', 'b')
    const { linkTiming } = await import('../link-lock.js')
    Object.assign(linkTiming, { stale: 60, look: 5 })
    const orivon = disk.orivon as Orivon
    const old = await orivon.fs.readFile(`${LOCK}/free`)
    one.linkSync('a', 'c')
    await orivon.fs.writeFile(`${LOCK}/held-aa-0`, old)
    await orivon.fs.rename(`${LOCK}/free`, `${LOCK}/held-bb-0`)
    await other.promises.link('a', 'd')
    expect([readdirSync(join(disk.root, LOCK)), other.statSync('a')?.nlink, text(other, 'c')]).toEqual([['free'], 4, 'bytes'])
  })

  it('a call of a holder that has lost it is not made', async () => {
    const { one, other, disk, sync } = await twoRealms()
    one.writeFileSync('a', 'bytes')
    one.linkSync('seed', 'seed2')
    const clock = vi.spyOn(Date, 'now')
    const rename = sync['rename'] as (...args: string[]) => unknown
    let away = false
    // The holder is suspended just before it moves the bytes: when it wakes the token is another's.
    sync['stat'] = ((real) => (path: string) => {
      const answer = real(path)
      if (path === '.' || away || !readdirSync(join(disk.root, LOCK)).some((name) => name.startsWith('held-'))) return answer
      away = true
      const [held] = readdirSync(join(disk.root, LOCK))
      rename(`${LOCK}/${String(held)}`, `${LOCK}/held-thief-0`)
      const later = Date.now() + 5000
      clock.mockImplementation(() => later)
      setTimeout(() => { rename(`${LOCK}/held-thief-0`, `${LOCK}/free`) }, 20)
      return answer
    })(sync['stat'] as (path: string) => unknown)
    await other.promises.link('a', 'b')
    clock.mockRestore()
    expect(away).toBe(true)
    expect([text(one, 'a'), text(other, 'b'), other.statSync('a')?.nlink, readdirSync(join(disk.root, LOCK))]).toEqual(['bytes', 'bytes', 2, ['free']])
  })
})
