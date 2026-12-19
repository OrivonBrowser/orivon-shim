// mkdtempDisposableSync and fs.promises.mkdtempDisposable (disposable.ts): a made folder and an object that removes it.
// Measured on Node 24.11 first; the argument errors are held to the Node running the tests.

import nodeFs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, rejectionOf, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

describe('mkdtempDisposableSync', () => {
  it('makes the folder and answers its path, a remove and [Symbol.dispose], with Node\'s keys on a plain object', async () => {
    const { fs, disk } = await loadShim('worker')
    const made = fs.mkdtempDisposableSync('tmp-')
    expect(made.path.startsWith('tmp-')).toBe(true)
    expect(await disk.existsOnDisk(made.path)).toBe(true)
    expect(Object.keys(made)).toEqual(['path', 'remove'])
    expect(Object.getOwnPropertySymbols(made)).toEqual([Symbol.dispose])
    expect(Object.getPrototypeOf(made)).toBe(Object.prototype)
    expect(made.remove.length).toBe(0)
    expect(made[Symbol.dispose].name).toBe('[Symbol.dispose]')
    const node = nodeFs.mkdtempDisposableSync(`${disk.root}/n-`)
    expect(Object.keys(node)).toEqual(Object.keys(made))
    expect(Object.getOwnPropertySymbols(node)).toEqual(Object.getOwnPropertySymbols(made))
    node.remove()
  })

  it('removes the folder with everything in it, and removing again, or after the folder is gone, is silent', async () => {
    const { fs, disk } = await loadShim('worker')
    const made = fs.mkdtempDisposableSync('tmp-')
    await fs.promises.mkdir(`${made.path}/sub`)
    await fs.promises.writeFile(`${made.path}/sub/f.txt`, 'x')
    expect(made.remove()).toBeUndefined()
    expect(await disk.existsOnDisk(made.path)).toBe(false)
    expect(() => { made.remove() }).not.toThrow()
    expect(() => { made[Symbol.dispose]() }).not.toThrow()
    const again = fs.mkdtempDisposableSync('tmp-')
    await fs.promises.rm(again.path, { recursive: true })
    expect(() => { again.remove() }).not.toThrow()
  })

  it('cleans up at the end of a `using` block', async () => {
    const { fs, disk } = await loadShim('worker')
    let path = ''
    {
      using made = fs.mkdtempDisposableSync('tmp-')
      path = made.path
      expect(await disk.existsOnDisk(path)).toBe(true)
    }
    expect(await disk.existsOnDisk(path)).toBe(false)
  })

  it('makes it in a folder that exists, and fails as mkdtemp does where there is none', async () => {
    const { fs, disk } = await loadShim('worker')
    await fs.promises.mkdir('parent')
    const made = fs.mkdtempDisposableSync('parent/q-')
    expect(made.path.startsWith('parent/q-')).toBe(true)
    made.remove()
    const expected = shapeOf(thrownBy(() => { nodeFs.mkdtempDisposableSync(`${disk.root}/nope/x-`) }), disk.root)
    expect(expected).toMatchObject({ code: 'ENOENT', syscall: 'mkdtemp', path: 'nope/x-XXXXXX' })
    expect(shapeOf(thrownBy(() => { fs.mkdtempDisposableSync('nope/x-') }))).toEqual(expected)
  })

  it('checks its arguments as Node does, the options before the prefix', async () => {
    const { fs } = await loadShim('worker')
    for (const args of [[undefined], [5], ['x-', 5], ['x-', 'nope'], ['x-', { encoding: 'nope' }], [5, 5], ['a\0b']]) {
      expect(shapeOf(thrownBy(() => { (fs.mkdtempDisposableSync as Call)(...args) })), args.map(String).join(', '))
        .toEqual(shapeOf(thrownBy(() => { (nodeFs.mkdtempDisposableSync as Call)(...args) })))
    }
  })

  it('refuses encoding buffer as Node 24.11.1 does, which resolves the made path with path.resolve and leaves the folder', async () => {
    const { fs, disk } = await loadShim('worker')
    const expected = shapeOf(thrownBy(() => { nodeFs.mkdtempDisposableSync(`${disk.root}/b-`, { encoding: 'buffer' } as never) }))
    expect(expected).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    expect(shapeOf(thrownBy(() => { fs.mkdtempDisposableSync('b-', { encoding: 'buffer' }) }))).toEqual(expected)
    // One folder is the one Node's own call left, the other is the shim's.
    expect(nodeFs.readdirSync(disk.root).filter((name) => name.startsWith('b-'))).toHaveLength(2)
  })

  it('works on the page, where the twin has no open', async () => {
    const { fs, disk } = await loadShim('page')
    const made = fs.mkdtempDisposableSync('tmp-')
    expect(await disk.existsOnDisk(made.path)).toBe(true)
    made.remove()
    expect(await disk.existsOnDisk(made.path)).toBe(false)
  })
})

describe('fs.promises.mkdtempDisposable', () => {
  it('makes the folder and answers a path, a remove and [Symbol.asyncDispose] on an object with no prototype', async () => {
    const { fs, disk } = await loadShim('worker')
    const made = await fs.promises.mkdtempDisposable('tmp-')
    expect(await disk.existsOnDisk(made.path)).toBe(true)
    expect(Object.keys(made)).toEqual(['path', 'remove'])
    expect(Object.getOwnPropertySymbols(made)).toEqual([Symbol.asyncDispose])
    expect(Object.getPrototypeOf(made)).toBeNull()
    expect(made[Symbol.asyncDispose].name).toBe('[Symbol.asyncDispose]')
    const node = await nodeFs.promises.mkdtempDisposable(`${disk.root}/n-`)
    expect(Object.keys(node)).toEqual(Object.keys(made))
    expect(Object.getOwnPropertySymbols(node)).toEqual(Object.getOwnPropertySymbols(made))
    expect(Object.getPrototypeOf(node)).toBeNull()
    await node.remove()
    const removing = made.remove()
    expect(removing).toBeInstanceOf(Promise)
    await removing
    expect(await disk.existsOnDisk(made.path)).toBe(false)
    await expect(made.remove()).resolves.toBeUndefined()
    await expect(made[Symbol.asyncDispose]()).resolves.toBeUndefined()
  })

  it('removes the folder with everything in it at the end of an `await using` block', async () => {
    const { fs, disk } = await loadShim('worker')
    let path = ''
    {
      await using made = await fs.promises.mkdtempDisposable('tmp-')
      path = made.path
      await fs.promises.mkdir(`${path}/sub`)
      await fs.promises.writeFile(`${path}/sub/f.txt`, 'x')
    }
    expect(await disk.existsOnDisk(path)).toBe(false)
  })

  it('rejects as the sync form throws: the prefix, the options, a folder that is missing, and encoding buffer', async () => {
    const { fs, disk } = await loadShim('worker')
    for (const args of [[undefined], [5], ['x-', 5], ['x-', 'nope'], ['a\0b']]) {
      expect(shapeOf(await rejectionOf(async () => await (fs.promises.mkdtempDisposable as Call)(...args) as Promise<unknown>)), args.map(String).join(', '))
        .toEqual(shapeOf(await rejectionOf(async () => await (nodeFs.promises.mkdtempDisposable as Call)(...args) as Promise<unknown>)))
    }
    const missing = await rejectionOf(async () => { await fs.promises.mkdtempDisposable('nope/x-') })
    expect(missing).toMatchObject({ code: 'ENOENT' })
    const expected = shapeOf(await rejectionOf(async () => { await nodeFs.promises.mkdtempDisposable(`${disk.root}/b-`, { encoding: 'buffer' } as never) }))
    expect(shapeOf(await rejectionOf(async () => { await fs.promises.mkdtempDisposable('b-', { encoding: 'buffer' }) }))).toEqual(expected)
  })

  it('is a named export of fs/promises as well', async () => {
    await loadShim('worker')
    const named = await import('../promises.js')
    const made = await named.mkdtempDisposable('tmp-')
    await made.remove()
    expect(named.default.mkdtempDisposable).toBe(named.mkdtempDisposable)
  })
})
