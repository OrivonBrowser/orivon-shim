// The chown family (ownership.ts): Node's argument checks, in Node's order and words, then the check that the path or
// descriptor exists, and nothing set. The argument errors are held to the Node running the tests, call by call; the
// rest was measured on Node 24.11 first. Node on Windows sets no owner and checks nothing, so what is held to Node's
// answer for a path or a descriptor runs on a Linux host, whose answer the shim gives.

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { answerOf, loadShim, rejectionOf, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

describe('the arguments of chownSync, lchownSync and fchownSync', () => {
  const OWNER_CASES: ReadonlyArray<[string, unknown[]]> = [
    ['no path', [undefined, 0, 0]],
    ['a number as the path', [5, 0, 0]],
    ['a path with a null byte', ['a\0b', 0, 0]],
    ['a string uid', ['a.txt', '1', 0]],
    ['a fractional uid', ['a.txt', 1.5, 0]],
    ['a uid below -1', ['a.txt', -2, 0]],
    ['a uid above 2^32 - 1', ['a.txt', 2 ** 32, 0]],
    ['no gid', ['a.txt', 0]],
    ['a null gid', ['a.txt', 0, null]],
    ['a gid that is NaN', ['a.txt', 0, Number.NaN]]
  ]

  it.each(OWNER_CASES)('chownSync and lchownSync fail as Node does for %s', async (_name, args) => {
    const { fs } = await loadShim('worker')
    for (const member of ['chownSync', 'lchownSync'] as const) {
      const expected = thrownBy(() => (nodeFs[member] as Call)(...args))
      expect(expected, `Node's ${member} accepted it`).toBeDefined()
      expect(shapeOf(thrownBy(() => (fs[member] as Call)(...args)))).toEqual(shapeOf(expected))
    }
  })

  const DESCRIPTOR_CASES: ReadonlyArray<[string, unknown[]]> = [
    ['a string descriptor', ['x', 0, 0]],
    ['a negative descriptor', [-1, 0, 0]],
    ['a fractional descriptor', [1.5, 0, 0]],
    ['a uid that is a string', [3, 'x', 0]],
    ['a gid out of range', [3, 0, -2]]
  ]

  it.each(DESCRIPTOR_CASES)('fchownSync fails as Node does for %s, the ids before the descriptor', async (_name, args) => {
    const { fs } = await loadShim('worker')
    const expected = thrownBy(() => (nodeFs.fchownSync as Call)(...args))
    expect(expected).toBeDefined()
    expect(shapeOf(thrownBy(() => (fs.fchownSync as Call)(...args)))).toEqual(shapeOf(expected))
  })

  it('the callback forms check the callback first, then the path, then the ids, and throw before calling anything', async () => {
    const { fs } = await loadShim('worker')
    const combos: unknown[][] = [
      [undefined, 'x', 1, 'not a function'],
      ['a.txt', 'x', 1, () => {}],
      ['a.txt', 1, 'y', () => {}],
      [undefined, 1, 1, () => {}],
      ['a.txt', 1, 1, undefined]
    ]
    for (const member of ['chown', 'lchown'] as const) {
      for (const args of combos) {
        const expected = thrownBy(() => (nodeFs[member] as Call)(...args))
        expect(expected).toBeDefined()
        expect(shapeOf(thrownBy(() => (fs[member] as Call)(...args)))).toEqual(shapeOf(expected))
      }
    }
    for (const args of [[3, 'x', 1, 'not a function'], [3, 1, 'y', () => {}], ['a', 1, 1, () => {}], [3, 1, 1, undefined]]) {
      expect(shapeOf(thrownBy(() => (fs.fchown as Call)(...args)))).toEqual(shapeOf(thrownBy(() => (nodeFs.fchown as Call)(...args))))
    }
  })

  it('the promise forms reject with the same errors instead of throwing', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [[undefined, 0, 0], ['a.txt', 'x', 0], ['a.txt', 0, -2]]) {
      for (const member of ['chown', 'lchown'] as const) {
        const expected = await rejectionOf(async () => await (nodeFs.promises[member] as Call)(...args) as Promise<unknown>)
        expect(shapeOf(await rejectionOf(async () => await (fs.promises[member] as Call)(...args) as Promise<unknown>))).toEqual(shapeOf(expected))
      }
    }
  })
})

describe('chown, lchown and their forms on a path', () => {
  it('succeed on a file and a folder, in the three forms, and change nothing', async () => {
    const { fs, disk } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'hello')
    await fs.promises.mkdir('folder')
    for (const id of [0, 1000, -1, 2 ** 32 - 1]) {
      expect(await answerOf((done) => { fs.chown('a.txt', id, id, done) })).toEqual([null])
      expect(await answerOf((done) => { fs.lchown('folder', id, id, done) })).toEqual([null])
      await expect(fs.promises.chown('a.txt', id, -1)).resolves.toBeUndefined()
      await expect(fs.promises.lchown('folder', -1, id)).resolves.toBeUndefined()
      expect(fs.chownSync('a.txt', id, id)).toBeUndefined()
      expect(fs.lchownSync('folder', id, id)).toBeUndefined()
    }
    expect(await disk.readRealFile('a.txt')).toBe('hello')
  })

  it('chownSync and lchownSync work on the page, where the twin has no open', async () => {
    const { fs } = await loadShim('page')
    await fs.promises.writeFile('a.txt', 'hello')
    expect(() => { fs.chownSync('a.txt', 0, 0) }).not.toThrow()
    expect(() => { fs.lchownSync('a.txt', 0, 0) }).not.toThrow()
    expect(shapeOf(thrownBy(() => { fs.chownSync('nope', 0, 0) }))).toMatchObject({ code: 'ENOENT', syscall: 'chown', path: 'nope' })
  })

  it('call back from the event loop, never before the call returns', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const order: string[] = []
    const done = new Promise<void>((resolve) => { fs.chown('a.txt', 0, 0, () => { order.push('callback'); resolve() }) })
    order.push('returned')
    await done
    expect(order).toEqual(['returned', 'callback'])
  })

  it.skipIf(!HOST_IS_LINUX)('a path that is not there fails as Node fails it, naming the call and the path as written', async () => {
    const { fs, disk } = await loadShim('worker')
    for (const syscall of ['chown', 'lchown'] as const) {
      const real = thrownBy(() => { (nodeFs[`${syscall}Sync`] as Call)(join(disk.root, 'nope'), 0, 0) })
      const expected = shapeOf(real, disk.root)
      expect(expected).toMatchObject({ code: 'ENOENT', errno: -2, syscall, path: 'nope' })
      expect(shapeOf(thrownBy(() => { (fs[`${syscall}Sync`] as Call)('nope', 0, 0) }))).toEqual(expected)
      expect(shapeOf(await answerOf((done) => { (fs[syscall] as Call)('nope', 0, 0, done) }).then((args) => args[0] as Error | undefined) as never)).toEqual(expected)
      expect(shapeOf(await rejectionOf(async () => await (fs.promises[syscall] as Call)('nope', 0, 0) as Promise<unknown>))).toEqual(expected)
    }
  })

  it('a path outside the app\'s files is denied, as it is for every call', async () => {
    const { fs } = await loadShim('worker')
    expect(thrownBy(() => { fs.chownSync('/etc/passwd', 0, 0) })).toMatchObject({ code: 'EACCES', syscall: 'chown' })
    expect(await rejectionOf(async () => { await fs.promises.lchown('/etc/passwd', 0, 0) })).toMatchObject({ code: 'EACCES', syscall: 'lchown' })
  })

  it('are named exports of fs/promises as well', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const named = await import('../promises.js')
    await expect(named.chown('a.txt', 0, 0)).resolves.toBeUndefined()
    await expect(named.lchown('a.txt', 0, 0)).resolves.toBeUndefined()
    expect(named.default.chown).toBe(named.chown)
  })
})

describe('fchown and fchownSync on a descriptor', () => {
  it.skipIf(!HOST_IS_LINUX)('fchown succeeds on a descriptor from fs.open, calls back from the event loop, and an unknown descriptor reaches the callback as EBADF', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const [, fd] = await answerOf((done) => { fs.open('a.txt', done as never) }) as [null, number]
    const order: string[] = []
    const answered = new Promise<unknown[]>((resolve) => { fs.fchown(fd, 0, 0, (...args) => { order.push('callback'); resolve(args) }) })
    order.push('returned')
    expect(await answered).toEqual([null])
    expect(order).toEqual(['returned', 'callback'])
    const [error] = await answerOf((done) => { fs.fchown(9999, 0, 0, done as never) })
    expect(shapeOf(error as Error)).toEqual(shapeOf(await new Promise<Error>((resolve) => { nodeFs.fchown(9999, 0, 0, resolve as never) })))
    await answerOf((done) => { fs.close(fd, done) })
  })

  it.skipIf(!HOST_IS_LINUX)('fchownSync succeeds on a descriptor from openSync in a Worker, and is EBADF for any other, as Node words it', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const fd = fs.openSync('a.txt', 'r+')
    expect(fs.fchownSync(fd, 0, 0)).toBeUndefined()
    fs.closeSync(fd)
    const expected = shapeOf(thrownBy(() => { nodeFs.fchownSync(9999, 0, 0) }))
    expect(expected).toMatchObject({ code: 'EBADF', syscall: 'fchown' })
    expect(shapeOf(thrownBy(() => { fs.fchownSync(fd, 0, 0) }))).toMatchObject({ code: 'EBADF', syscall: 'fchown' })
  })

  it('fchownSync on the page has no descriptor to find: EBADF', async () => {
    const { fs } = await loadShim('page')
    expect(thrownBy(() => { fs.fchownSync(4, 0, 0) })).toMatchObject({ code: 'EBADF', syscall: 'fchown' })
  })
})
