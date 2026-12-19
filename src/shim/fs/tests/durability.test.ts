// fdatasync, fdatasyncSync and fsyncSync (durability.ts): the handle's one durability primitive under the names Node gives
// each in its errors. Held to the Node running the tests for the arguments and for an unknown descriptor.

import nodeFs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { answerOf, loadShim, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

describe('fdatasync', () => {
  it('syncs a descriptor from fs.open and calls back from the event loop with nothing', async () => {
    const { fs, calls } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const [, fd] = await answerOf((done) => { fs.open('a.txt', 'r+', done as never) }) as [null, number]
    const order: string[] = []
    const answered = new Promise<unknown[]>((resolve) => { fs.fdatasync(fd, (...args) => { order.push('callback'); resolve(args) }) })
    order.push('returned')
    expect(await answered).toEqual([null])
    expect(order).toEqual(['returned', 'callback'])
    expect(calls).toContain('open a.txt')
    await answerOf((done) => { fs.close(fd, done) })
  })

  it('answers an unknown descriptor to its callback as Node words it, and a descriptor of openSync as the other family\'s', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const [error] = await answerOf((done) => { fs.fdatasync(9999, done as never) })
    const expected = await new Promise<Error>((resolve) => { nodeFs.fdatasync(9999, resolve as never) })
    expect(shapeOf(error as Error)).toEqual(shapeOf(expected))
    expect(shapeOf(error as Error)).toMatchObject({ code: 'EBADF', errno: -9, syscall: 'fdatasync', message: 'EBADF: bad file descriptor, fdatasync' })
    const fd = fs.openSync('a.txt', 'r+')
    const [other] = await answerOf((done) => { fs.fdatasync(fd, done as never) })
    expect(other).toMatchObject({ code: 'EBADF', syscall: 'fdatasync', message: expect.stringContaining('fs.openSync') as string })
    fs.closeSync(fd)
  })

  it('checks the callback before the descriptor, and throws both errors, as Node does', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [[3], [3, 'not a function'], ['x', () => {}], [-1, () => {}], [1.5, () => {}], ['x']]) {
      expect(shapeOf(thrownBy(() => { (fs.fdatasync as Call)(...args) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.fdatasync as Call)(...args) })))
    }
  })
})

describe.each([['fsyncSync', 'fsync'], ['fdatasyncSync', 'fdatasync']] as const)('%s', (member, syscall) => {
  it('syncs a descriptor from openSync in a Worker and returns nothing', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const fd = fs.openSync('a.txt', 'r+')
    expect(fs[member](fd)).toBeUndefined()
    fs.closeSync(fd)
    expect(thrownBy(() => { fs[member](fd) })).toMatchObject({ code: 'EBADF', syscall })
  })

  it('fails as Node does for an unknown descriptor and for a value that is not one', async () => {
    const { fs } = await loadShim('worker')
    for (const fd of [9999, 'x', -1, 1.5, undefined, null]) {
      expect(shapeOf(thrownBy(() => { (fs[member] as Call)(fd) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs[member] as Call)(fd) })))
    }
  })

  it('names the other family for a descriptor of fs.open, and finds no descriptor at all on the page', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const handle = await fs.promises.open('a.txt', 'r+')
    expect(thrownBy(() => { fs[member](handle.fd) })).toMatchObject({ code: 'EBADF', syscall, message: expect.stringContaining('fs.open') as string })
    await handle.close()
    const page = await loadShim('page')
    expect(thrownBy(() => { page.fs[member](4) })).toMatchObject({ code: 'EBADF', syscall })
  })
})
