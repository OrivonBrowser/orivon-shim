// statfs, statfsSync and fs.promises.statfs (statfs.ts): fixed figures in Node's shape, the path must exist, and
// `bigint: true` answers every figure as a bigint. The shape and the argument errors are held to the Node running the tests.

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { answerOf, loadShim, rejectionOf, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

const FIGURES = ['type', 'bsize', 'frsize', 'blocks', 'bfree', 'bavail', 'files', 'ffree']

describe('the answer', () => {
  it('has Node\'s figures in its order, with the `frsize` of a later Node after `bsize`, on a class of its own named StatFs', async () => {
    const { fs } = await loadShim('worker')
    const mine = fs.statfsSync('.')
    const node = nodeFs.statfsSync('.')
    expect(Object.keys(mine)).toEqual(FIGURES)
    // The Node that runs the tests may be one before `frsize`.
    expect(Object.keys(mine).filter((key) => key in node || key !== 'frsize')).toEqual(Object.keys(node))
    expect(mine.constructor.name).toBe(node.constructor.name)
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(mine))).toEqual(Object.getOwnPropertyNames(Object.getPrototypeOf(node)))
    expect(Object.values(mine).every((figure) => typeof figure === 'number' && Number.isSafeInteger(figure))).toBe(true)
  })

  it('has room: a block size of 4096 and free blocks and files by the billion, the same for every path', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const here = fs.statfsSync('.')
    expect(here).toMatchObject({ type: 0, bsize: 4096 })
    expect(Number(here.bavail) * Number(here.bsize)).toBeGreaterThan(2 ** 40)
    expect(fs.statfsSync('a.txt')).toEqual(here)
  })

  it('is a bigint in every field with `bigint: true`, and only for `true`', async () => {
    const { fs } = await loadShim('worker')
    const big = fs.statfsSync('.', { bigint: true })
    expect(Object.keys(big)).toEqual(FIGURES)
    expect(Object.values(big).every((figure) => typeof figure === 'bigint')).toBe(true)
    expect(big.bsize).toBe(4096n)
    expect(typeof (fs.statfsSync as Call)('.', { bigint: 1 })).toBe('object')
    expect(Object.values((fs.statfsSync as Call)('.', { bigint: 1 }) as object).every((figure) => typeof figure === 'number')).toBe(true)
    expect(Object.values((fs.statfsSync as Call)('.', 'x') as object).every((figure) => typeof figure === 'number')).toBe(true)
    expect(Object.values(nodeFs.statfsSync('.', { bigint: true })).every((figure) => typeof figure === 'bigint')).toBe(true)
  })

  it('reads options.bigint, so a null options object fails as it does in Node', async () => {
    const { fs } = await loadShim('worker')
    expect(shapeOf(thrownBy(() => { (fs.statfsSync as Call)('.', null) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.statfsSync as Call)('.', null) })))
  })
})

describe('statfs, statfsSync and fs.promises.statfs on a path', () => {
  it('answer for a file and a folder in the three forms, from the event loop for the callback', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const order: string[] = []
    const answered = new Promise<unknown[]>((resolve) => { fs.statfs('a.txt', (...args) => { order.push('callback'); resolve(args) }) })
    order.push('returned')
    const [error, stats] = await answered
    expect(error).toBeNull()
    expect(Object.keys(stats as object)).toEqual(FIGURES)
    expect(order).toEqual(['returned', 'callback'])
    const [, big] = await answerOf((done) => { fs.statfs('.', { bigint: true }, done as never) })
    expect(typeof (big as { bsize: unknown }).bsize).toBe('bigint')
    expect(typeof (await fs.promises.statfs('a.txt')).bsize).toBe('number')
    expect(typeof (await fs.promises.statfs('.', { bigint: true })).bsize).toBe('bigint')
    expect((await fs.promises.statfs(Buffer.from('a.txt'))).constructor.name).toBe('StatFs')
  })

  it('work on the page, where the twin has no open', async () => {
    const { fs } = await loadShim('page')
    await fs.promises.writeFile('a.txt', 'x')
    expect(typeof fs.statfsSync('a.txt').bsize).toBe('number')
  })

  it('fail ENOENT for a path that is not there, as Node words it, naming statfs and the path as written', async () => {
    const { fs, disk } = await loadShim('worker')
    const expected = shapeOf(thrownBy(() => { nodeFs.statfsSync(join(disk.root, 'nope')) }), disk.root)
    expect(expected).toMatchObject({ code: 'ENOENT', errno: -2, syscall: 'statfs', path: 'nope' })
    expect(shapeOf(thrownBy(() => { fs.statfsSync('nope') }))).toEqual(expected)
    expect(shapeOf((await answerOf((done) => { fs.statfs('nope', done as never) }))[0] as Error)).toEqual(expected)
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.statfs('nope') }))).toEqual(expected)
  })

  it('check the callback first and then the path, as Node does, and reject a bad path from the promise form', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [['.'], ['.', 'x'], [undefined, () => {}], [5, () => {}], ['a\0b', () => {}]]) {
      expect(shapeOf(thrownBy(() => { (fs.statfs as Call)(...args) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.statfs as Call)(...args) })))
    }
    for (const path of [undefined, 5, 'a\0b']) {
      expect(shapeOf(thrownBy(() => { (fs.statfsSync as Call)(path) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.statfsSync as Call)(path) })))
    }
    expect(await rejectionOf(async () => { await (fs.promises.statfs as Call)(undefined) as Promise<unknown> })).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
  })

  it('are denied for a path outside the app\'s files, and are a named export of fs/promises', async () => {
    const { fs } = await loadShim('worker')
    expect(thrownBy(() => { fs.statfsSync('/etc') })).toMatchObject({ code: 'EACCES', syscall: 'statfs' })
    const named = await import('../promises.js')
    expect(typeof (await named.statfs('.')).bsize).toBe('number')
    expect(named.default.statfs).toBe(named.statfs)
  })
})
