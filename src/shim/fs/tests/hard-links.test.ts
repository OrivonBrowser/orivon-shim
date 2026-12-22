// link, linkSync and fs.promises.link (hard-links.ts) over the store of links, beside Node's own on the same steps: two
// names for one file, the order that keeps the bytes if a tab dies, and Node's errors.

import nodeFs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { answerOf, loadShim, rejectionOf, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

describe('the arguments of link and linkSync', () => {
  const CASES: ReadonlyArray<[string, unknown[]]> = [
    ['no source', [undefined, 'b']],
    ['a number as the source', [5, 'b']],
    ['no destination', ['a', undefined]],
    ['a destination with a null byte', ['a', 'b\0c']]
  ]

  it.each(CASES)('fail as Node does for %s, naming existingPath and newPath', async (_name, args) => {
    const { fs } = await loadShim('worker')
    const expected = thrownBy(() => (nodeFs.linkSync as Call)(...args))
    expect(expected).toBeDefined()
    expect(shapeOf(thrownBy(() => (fs.linkSync as Call)(...args)))).toEqual(shapeOf(expected))
    const callback = (...rest: unknown[]) => [...args, ...rest]
    expect(shapeOf(thrownBy(() => (fs.link as Call)(...callback(() => {}))))).toEqual(shapeOf(thrownBy(() => (nodeFs.link as Call)(...callback(() => {})))))
  })

  it('link checks its callback first, as Node does', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [['a', 'b'], [undefined, 'b', 'not a function'], ['a', 'b', undefined]]) {
      expect(shapeOf(thrownBy(() => (fs.link as Call)(...args)))).toEqual(shapeOf(thrownBy(() => (nodeFs.link as Call)(...args))))
    }
  })

  it('the promise form rejects with the same errors', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [[undefined, 'b'], ['a', 5], ['a', 'b\0c']]) {
      const expected = await rejectionOf(async () => await (nodeFs.promises.link as Call)(...args) as Promise<unknown>)
      expect(shapeOf(await rejectionOf(async () => await (fs.promises.link as Call)(...args) as Promise<unknown>))).toEqual(shapeOf(expected))
    }
  })
})

type Real = typeof nodeFs

/** The same steps on Node's fs, at paths under a real folder, and on the shim's, compared. */
async function both (run: (fs: Real, at: (name: string) => string) => unknown, twin: 'worker' | 'page' = 'worker'): Promise<[unknown, unknown]> {
  const { fs } = await loadShim(twin)
  const node = mkdtempSync(join(tmpdir(), 'orivon-link-'))
  try {
    return [await run(fs as unknown as Real, (name) => name), await run(nodeFs, (name) => join(node, name))]
  } finally {
    rmSync(node, { recursive: true, force: true })
  }
}

const code = (run: () => unknown): string | undefined => { try { run() } catch (error) { return (error as { code?: string }).code } return undefined }

describe('link, two names for one file', () => {
  // Beside Node's `link` on Linux's disk.
  it.runIf(HOST_IS_LINUX).each(['worker', 'page'] as const)('answers as Node does after a write through either name, on the %s', async (twin) => {
    const [ours, real] = await both((fs, at) => {
      const seen: unknown[] = []
      const stat = (name: string): unknown => { const s = fs.lstatSync(at(name)); return [s.isFile(), s.nlink, s.size] }
      fs.writeFileSync(at('a'), 'one')
      seen.push(stat('a'))
      fs.linkSync(at('a'), at('b'))
      seen.push(stat('a'), stat('b'), fs.statSync(at('a')).ino === fs.statSync(at('b')).ino)
      fs.writeFileSync(at('b'), 'two!')
      seen.push(fs.readFileSync(at('a'), 'utf8'), stat('a'))
      fs.writeFileSync(at('a'), 'six')
      seen.push(fs.readFileSync(at('b'), 'utf8'), code(() => fs.readlinkSync(at('a'))), fs.realpathSync(at('a')).endsWith('a'))
      fs.chmodSync(at('a'), 0o700)
      seen.push(fs.statSync(at('b')).mode & 0o777)
      return seen
    }, twin)
    expect(ours).toEqual(real)
  })

  it('unlink drops one name, and the last takes the bytes; rm of a name leaves an open handle of the other reading', async () => {
    const [ours, real] = await both((fs, at) => {
      fs.writeFileSync(at('a'), 'kept')
      fs.linkSync(at('a'), at('b'))
      const fd = fs.openSync(at('b'), 'r')
      fs.unlinkSync(at('a'))
      const seen: unknown[] = [fs.existsSync(at('a')), fs.readFileSync(at('b'), 'utf8'), fs.statSync(at('b')).nlink]
      fs.rmSync(at('b'))
      const buffer = Buffer.alloc(4)
      fs.readSync(fd, buffer, 0, 4, 0)
      seen.push(buffer.toString(), fs.existsSync(at('b')))
      fs.closeSync(fd)
      return seen
    })
    expect(ours).toEqual(real)
  })

  it('leaves no data behind once the last name is gone, a folder removed with its names included', async () => {
    const { fs, disk } = await loadShim('worker')
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('d/a', 'x')
    await fs.promises.link('d/a', 'd/b')
    await fs.promises.link('d/a', 'c')
    await fs.promises.rm('d', { recursive: true })
    expect([await fs.promises.readFile('c', 'utf8'), (await fs.promises.stat('c')).nlink]).toEqual(['x', 1])
    await fs.promises.rm('c')
    expect((await disk.orivon.fs.readdir('.orivon-shim-links')).filter((name) => name.startsWith('h'))).toEqual([])
  })

  it.runIf(HOST_IS_LINUX)('rename moves a name, onto its own other name does nothing, and onto another file replaces it', async () => {
    const [ours, real] = await both((fs, at) => {
      fs.writeFileSync(at('a'), 'x')
      fs.writeFileSync(at('z'), 'z')
      fs.linkSync(at('a'), at('b'))
      fs.renameSync(at('a'), at('b'))
      const seen: unknown[] = [fs.existsSync(at('a')), fs.existsSync(at('b'))]
      fs.renameSync(at('a'), at('c'))
      fs.writeFileSync(at('c'), 'through')
      seen.push(fs.readFileSync(at('b'), 'utf8'), fs.statSync(at('b')).nlink)
      fs.renameSync(at('z'), at('c'))
      seen.push(fs.readFileSync(at('c'), 'utf8'), fs.readFileSync(at('b'), 'utf8'), fs.statSync(at('b')).nlink)
      return seen
    })
    expect(ours).toEqual(real)
  })

  // macOS' `link` follows a symbolic link.
  it.runIf(HOST_IS_LINUX)('a link to a symbolic link is a second name of the link itself', async () => {
    const [ours, real] = await both((fs, at) => {
      fs.writeFileSync(at('a'), 'x')
      fs.symlinkSync('a', at('s'))
      fs.linkSync(at('s'), at('t'))
      return [fs.lstatSync(at('t')).isSymbolicLink(), fs.lstatSync(at('s')).nlink, fs.readlinkSync(at('t')), fs.readFileSync(at('t'), 'utf8'), fs.statSync(at('a')).nlink]
    })
    expect(ours).toEqual(real)
  })

  it('makes the lock-file way work: link, then nlink 2, and a second claim is EEXIST', async () => {
    const [ours, real] = await both(async (fs, at) => {
      await fs.promises.writeFile(at('mine.1'), '1')
      await fs.promises.writeFile(at('mine.2'), '2')
      await fs.promises.link(at('mine.1'), at('lock'))
      const lost = await fs.promises.link(at('mine.2'), at('lock')).catch((error: { code: string }) => error.code)
      return [(await fs.promises.stat(at('mine.1'))).nlink, (await fs.promises.stat(at('mine.2'))).nlink, lost, await fs.promises.readFile(at('lock'), 'utf8')]
    })
    expect(ours).toEqual(real)
  })

  it('refuses a folder with EPERM in every form, as Node does, naming both paths and making nothing', async () => {
    const { fs, disk } = await loadShim('worker')
    await fs.promises.mkdir('d')
    const expected = shapeOf(thrownBy(() => { nodeFs.linkSync(join(disk.root, 'd'), join(disk.root, 'd2')) }), disk.root)
    expect(shapeOf(thrownBy(() => { fs.linkSync('d', 'd2') }))).toEqual(expected)
    expect(shapeOf((await answerOf((done) => { fs.link('d', 'd2', done) }))[0] as Error)).toEqual(expected)
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.link('d', 'd2') }))).toEqual(expected)
    expect(await disk.existsOnDisk('d2')).toBe(false)
  })

  it('is EXDEV to or from a folder the person picked', async () => {
    const { fs } = await loadShim('worker')
    const { registerPickedFile } = await import('../../../shim-electron/picked-paths.js')
    const picked = registerPickedFile(createFakeFileHandle(new Uint8Array(1)).handle, 'a.txt')
    await fs.promises.writeFile('a', 'x')
    expect(await rejectionOf(async () => { await fs.promises.link(picked, 'b') })).toMatchObject({ code: 'EXDEV', errno: -18 })
    expect(thrownBy(() => { fs.linkSync('a', picked) })).toMatchObject({ code: 'EXDEV', syscall: 'link' })
  })

  it('two realms linking to one name at once: one wins', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('one', '1')
    await fs.promises.writeFile('two', '2')
    await fs.promises.stat('one')
    vi.resetModules()
    const second = await import('../fs.js')
    const outcomes = await Promise.all([[fs, 'one'], [second, 'two']].map(async ([realm, from]) =>
      await (realm as typeof fs).promises.link(from as string, 'lock').then(() => 'made', (error: { code: string }) => error.code)))
    expect(outcomes.sort()).toEqual(['EEXIST', 'made'])
  })
})

describe('the last name of a hard link', () => {
  it.each(['worker', 'page'] as const)('is an ordinary file with no entry again, as after an atomic publish, on the %s', async (twin) => {
    const { fs, disk } = await loadShim(twin)
    fs.writeFileSync('tmp', 'whole')
    fs.chmodSync('tmp', 0o700)
    fs.linkSync('tmp', 'out')
    fs.unlinkSync('tmp')
    expect(Buffer.from(await disk.orivon.fs.readFile('out')).toString()).toBe('whole')
    expect((await disk.orivon.fs.readdir('.orivon-shim-links')).filter((name) => !name.startsWith('m'))).toEqual(['lock'])
    expect([fs.statSync('out')?.nlink, Number(fs.statSync('out')?.mode) & 0o777]).toEqual([1, 0o700])
  })

  it('is so whichever name goes, by unlink, rm or a rename over it', async () => {
    const { fs, disk } = await loadShim('worker')
    const onDisk = async (name: string): Promise<string> => Buffer.from(await disk.orivon.fs.readFile(name)).toString()
    for (const [kept, remove] of [
      ['a1', async () => { await fs.promises.unlink('b1') }],
      ['b2', async () => { await fs.promises.rm('a2') }],
      ['a3', async () => { await fs.promises.writeFile('z', 'z'); await fs.promises.rename('z', 'b3') }]
    ] as const) {
      const n = kept.slice(1)
      await fs.promises.writeFile(`a${n}`, `bytes ${n}`)
      await fs.promises.link(`a${n}`, `b${n}`)
      expect(await onDisk(`a${n}`)).toBe('')
      await remove()
      expect(await onDisk(kept)).toBe(`bytes ${n}`)
    }
    expect(await disk.orivon.fs.readdir('.orivon-shim-links')).toEqual(['lock'])
  })
})

describe('a tab that died in the middle', () => {
  const entry = (path: string, id: string): string => JSON.stringify({ version: 1, path, target: `/orivon/app/.orivon-shim-links/h${id}`, hard: id })

  /** What link leaves at each step, built on disk, then read by a fresh realm. */
  async function leftAt (step: 'entry' | 'renamed'): Promise<unknown> {
    const { fs, disk } = await loadShim('worker')
    await disk.orivon.fs.mkdir('.orivon-shim-links')
    const { entryNameFor } = await import('../link-entry-name.js')
    await disk.orivon.fs.writeFile(`.orivon-shim-links/${entryNameFor('a')}`, new TextEncoder().encode(entry('a', 'ab')))
    await disk.orivon.fs.writeFile(step === 'entry' ? 'a' : '.orivon-shim-links/hab', new TextEncoder().encode('bytes'))
    return await fs.promises.readFile('a', 'utf8')
  }

  it.each(['entry', 'renamed'] as const)('keeps the bytes under the name after the %s step', async (step) => {
    expect(await leftAt(step)).toBe('bytes')
  })

  it('links a source again that a dead tab had only written the entry of', async () => {
    const { fs, disk } = await loadShim('worker')
    await disk.orivon.fs.mkdir('.orivon-shim-links')
    const { entryNameFor } = await import('../link-entry-name.js')
    await disk.orivon.fs.writeFile(`.orivon-shim-links/${entryNameFor('a')}`, new TextEncoder().encode(entry('a', 'ab')))
    await disk.orivon.fs.writeFile('a', new TextEncoder().encode('bytes'))
    await fs.promises.link('a', 'b')
    expect([await fs.promises.readFile('b', 'utf8'), (await fs.promises.stat('a')).nlink]).toEqual(['bytes', 2])
  })
})

describe('link when something else is wrong, which is answered as Node answers it', () => {
  it('a missing source is ENOENT naming both paths', async () => {
    const { fs, disk } = await loadShim('worker')
    const expected = shapeOf(thrownBy(() => { nodeFs.linkSync(join(disk.root, 'nope'), join(disk.root, 'x')) }), disk.root)
    expect(expected).toMatchObject({ code: 'ENOENT', errno: -2, syscall: 'link', path: 'nope', dest: 'x' })
    expect(shapeOf(thrownBy(() => { fs.linkSync('nope', 'x') }))).toEqual(expected)
    expect(shapeOf((await answerOf((done) => { fs.link('nope', 'x', done) }))[0] as Error)).toEqual(expected)
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.link('nope', 'x') }))).toEqual(expected)
  })

  it('a destination that is taken is EEXIST, and one in a folder that is missing is ENOENT', async () => {
    const { fs, disk } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    await fs.promises.writeFile('b.txt', 'y')
    const taken = shapeOf(thrownBy(() => { nodeFs.linkSync(join(disk.root, 'a.txt'), join(disk.root, 'b.txt')) }), disk.root)
    expect(taken).toMatchObject({ code: 'EEXIST', errno: -17, path: 'a.txt', dest: 'b.txt' })
    expect(shapeOf(thrownBy(() => { fs.linkSync('a.txt', 'b.txt') }))).toEqual(taken)
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.link('a.txt', 'b.txt') }))).toEqual(taken)
    const away = shapeOf(thrownBy(() => { nodeFs.linkSync(join(disk.root, 'a.txt'), join(disk.root, 'gone/b.txt')) }), disk.root)
    expect(away).toMatchObject({ code: 'ENOENT', path: 'a.txt', dest: 'gone/b.txt' })
    expect(shapeOf(thrownBy(() => { fs.linkSync('a.txt', 'gone/b.txt') }))).toEqual(away)
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.link('a.txt', 'gone/b.txt') }))).toEqual(away)
  })

  it('a path outside the app\'s files is denied, as it is for every call', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    expect(thrownBy(() => { fs.linkSync('a.txt', '/etc/b') })).toMatchObject({ code: 'EACCES' })
    expect(await rejectionOf(async () => { await fs.promises.link('/etc/a', 'b') })).toMatchObject({ code: 'EACCES' })
  })

  it('is a named export of fs/promises as well', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const named = await import('../promises.js')
    await named.link('a.txt', 'b.txt')
    expect(await fs.promises.readFile('b.txt', 'utf8')).toBe('x')
    expect(named.default.link).toBe(named.link)
  })
})
