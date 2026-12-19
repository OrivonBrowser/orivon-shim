// The deprecated `fs.exists(path, callback)` (exists.ts): `access` answering one boolean, never an error. Held to the Node
// running the tests for what a path that is not a path answers and for what the callback is told.

import nodeFs from 'node:fs'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { answerOf, loadShim, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

describe('fs.exists', () => {
  it('tells its callback whether the path exists, as the only argument, and from the event loop', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    await fs.promises.mkdir('folder')
    const order: string[] = []
    const first = new Promise<unknown[]>((resolve) => { fs.exists('a.txt', (...args) => { order.push('callback'); resolve(args) }) })
    order.push('returned')
    expect(await first).toEqual([true])
    expect(order).toEqual(['returned', 'callback'])
    expect(await answerOf((done) => { fs.exists('folder', done as never) })).toEqual([true])
    expect(await answerOf((done) => { fs.exists('nope', done as never) })).toEqual([false])
    expect(await answerOf((done) => { fs.exists(Buffer.from('a.txt'), done as never) })).toEqual([true])
    expect(await answerOf((done) => { fs.exists('/etc/passwd', done as never) })).toEqual([false])
  })

  it('answers false from the call itself for a value that is not a path, as Node does', async () => {
    const { fs } = await loadShim('worker')
    for (const value of [undefined, null, 5, {}, 'a\0b']) {
      const seen: unknown[] = []
      fs.exists(value as never, (found) => { seen.push(found) })
      expect(seen, `exists(${String(value)}) did not answer before it returned`).toEqual([false])
      const nodeSeen: unknown[] = []
      ;(nodeFs.exists as Call)(value, (found: unknown) => { nodeSeen.push(found) })
      expect(nodeSeen).toEqual([false])
    }
  })

  it('throws the callback\'s error before it does anything, as Node does', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [['a.txt'], ['a.txt', 3], [undefined], [undefined, 'x']]) {
      expect(shapeOf(thrownBy(() => { (fs.exists as Call)(...args) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.exists as Call)(...args) })))
    }
  })

  it('works through util.promisify, which answers the boolean instead of rejecting with it', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('a.txt', 'x')
    const { promisify: shimPromisify } = await import('../../polyfills/util.js')
    const exists = shimPromisify(fs.exists as never) as (path: unknown) => Promise<boolean>
    expect(await exists('a.txt')).toBe(true)
    expect(await exists('nope')).toBe(false)
    expect(await exists(undefined)).toBe(false)
    expect(typeof promisify(fs.exists)).toBe('function')
    expect(Object.getOwnPropertyDescriptor(fs.exists, Symbol.for('nodejs.util.promisify.custom'))).toEqual(Object.getOwnPropertyDescriptor(nodeFs.exists, Symbol.for('nodejs.util.promisify.custom')) === undefined
      ? undefined
      : expect.objectContaining({ writable: false, enumerable: false, configurable: false }))
    expect((fs.exists as unknown as Record<symbol, { name: string }>)[Symbol.for('nodejs.util.promisify.custom')]?.name).toBe('exists')
  })

  it('is on the default export and the named exports, with Node\'s length', async () => {
    const { fs } = await loadShim('worker')
    expect(fs.default.exists).toBe(fs.exists)
    expect(fs.exists.length).toBe(nodeFs.exists.length)
  })
})
