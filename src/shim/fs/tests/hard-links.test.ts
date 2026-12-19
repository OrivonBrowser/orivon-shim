// link, linkSync and fs.promises.link (hard-links.ts): Node's argument checks, then the answers of a volume that has no
// hard links, which is what a path two names cannot share is on this fs: a missing source or a taken destination
// fail as they do anywhere, and anything else is `EPERM` naming both paths. Argument errors are held to the Node
// running the tests; the answers below were measured on Node 24.11 first (a hard link to a folder is the one `EPERM`
// Linux gives for an existing source and a free destination).

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { answerOf, loadShim, rejectionOf, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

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

describe('link on a file that exists, to a name that is free', () => {
  it('fails EPERM in every form, as Node does for a folder, naming both paths and making nothing', async () => {
    const { fs, disk } = await loadShim('worker')
    await fs.promises.mkdir('d')
    const real = thrownBy(() => { nodeFs.linkSync(join(disk.root, 'd'), join(disk.root, 'd2')) })
    const expected = shapeOf(real, disk.root)
    expect(expected).toMatchObject({ code: 'EPERM', errno: -1, syscall: 'link', path: 'd', dest: 'd2', message: "EPERM: operation not permitted, link 'd' -> 'd2'" })
    expect(shapeOf(thrownBy(() => { fs.linkSync('d', 'd2') }))).toEqual(expected)
    expect(shapeOf((await answerOf((done) => { fs.link('d', 'd2', done) }))[0] as Error)).toEqual(expected)
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.link('d', 'd2') }))).toEqual(expected)
    expect(await disk.existsOnDisk('d2')).toBe(false)
    await fs.promises.writeFile('a.txt', 'x')
    expect(shapeOf(thrownBy(() => { fs.linkSync('a.txt', 'b.txt') }))).toMatchObject({ code: 'EPERM', syscall: 'link', path: 'a.txt', dest: 'b.txt' })
    expect(await disk.existsOnDisk('b.txt')).toBe(false)
    expect(await disk.readRealFile('a.txt')).toBe('x')
  })

  it('quotes the paths as the app wrote them, a Buffer as its text', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    expect(thrownBy(() => { fs.linkSync(Buffer.from('a.txt'), Buffer.from('b.txt')) })).toMatchObject({ code: 'EPERM', path: 'a.txt', dest: 'b.txt' })
  })

  it('linkSync fails the same on the page, where the twin has no open', async () => {
    const { fs } = await loadShim('page')
    await fs.promises.writeFile('a.txt', 'x')
    expect(thrownBy(() => { fs.linkSync('a.txt', 'b.txt') })).toMatchObject({ code: 'EPERM', syscall: 'link' })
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
    expect(await rejectionOf(async () => { await named.link('a.txt', 'b.txt') })).toMatchObject({ code: 'EPERM' })
    expect(named.default.link).toBe(named.link)
  })
})
