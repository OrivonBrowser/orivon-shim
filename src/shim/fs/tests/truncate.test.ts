// truncate, truncateSync, ftruncateSync and fs.promises.truncate (truncate.ts). Node's `truncate` is an open for
// reading and writing, a truncate of the descriptor and a close, so what is measured is the bytes on the disk
// afterwards and the errors of the open, held to the Node running the tests where the call can be made beside it.
// Node 24 no longer takes a descriptor as the path; it is refused as any other value that is not a path.

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { answerOf, loadShim, rejectionOf, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Call = (...args: unknown[]) => unknown

/** The paths whose open fails, run beside Node: a missing file on every host, a folder on Linux (Node on Windows opens a folder to write and fails the truncate instead). */
const ON_HOST = HOST_IS_LINUX ? ['nope', 'folder'] : ['nope']

type GlobalWithOrivon = typeof globalThis & { orivon: { fs: { open: (...args: unknown[]) => Promise<{ close: () => Promise<void> }> } } }

/** Counts the handles opened over orivon.fs, and how many of them were closed, so a call that leaves one open shows. */
function countAsyncHandles (): { opened: () => number, closed: () => number } {
  const fs = (globalThis as unknown as GlobalWithOrivon).orivon.fs
  const open = fs.open.bind(fs)
  let opened = 0
  let closed = 0
  fs.open = async (...args) => {
    const handle = await open(...args)
    opened += 1
    const close = handle.close.bind(handle)
    handle.close = async () => { closed += 1; await close() }
    return handle
  }
  return { opened: () => opened, closed: () => closed }
}

type SyncOpen = (...args: unknown[]) => { close: () => void }

/** The same for the Worker's synchronous handles. */
function countSyncHandles (): { opened: () => number, closed: () => number } {
  const twin = ((globalThis as unknown as { orivon: Record<symbol, { fs: { open: SyncOpen } }> }).orivon[Symbol.for('orivon.synchronous')] as { fs: { open: SyncOpen } }).fs
  const open = twin.open.bind(twin)
  let opened = 0
  let closed = 0
  twin.open = (...args) => {
    const handle = open(...args)
    opened += 1
    const close = handle.close.bind(handle)
    handle.close = () => { closed += 1; close() }
    return handle
  }
  return { opened: () => opened, closed: () => closed }
}

/** `hello world` in a file the shim made, and the same bytes in a file Node made beside it. */
async function seeded (twin: 'worker' | 'page') {
  const made = await loadShim(twin)
  await made.fs.promises.writeFile('a.txt', 'hello world')
  return made
}

describe('truncate and fs.promises.truncate', () => {
  it('cut a file to a length, pad it with zeros when the length is more, and empty it with none', async () => {
    const { fs, disk } = await seeded('worker')
    expect(await answerOf((done) => { fs.truncate('a.txt', 5, done) })).toEqual([null])
    expect(await disk.readRealFile('a.txt')).toBe('hello')
    expect(await answerOf((done) => { fs.truncate('a.txt', 8, done) })).toEqual([null])
    expect(await disk.readRealFile('a.txt')).toBe('hello\0\0\0')
    expect(await answerOf((done) => { fs.truncate('a.txt', done) })).toEqual([null])
    expect(await disk.readRealFile('a.txt')).toBe('')
    await fs.promises.writeFile('a.txt', 'hello world')
    await expect(fs.promises.truncate('a.txt', 3)).resolves.toBeUndefined()
    expect(await disk.readRealFile('a.txt')).toBe('hel')
    await expect(fs.promises.truncate('a.txt')).resolves.toBeUndefined()
    expect(await disk.readRealFile('a.txt')).toBe('')
  })

  it('treat a negative length as zero and an undefined one as zero, as Node does', async () => {
    const { fs, disk } = await seeded('worker')
    await fs.promises.truncate('a.txt', -1)
    expect(await disk.readRealFile('a.txt')).toBe('')
    await fs.promises.writeFile('a.txt', 'hello world')
    expect(await answerOf((done) => { fs.truncate('a.txt', undefined, done as never) })).toEqual([null])
    expect(await disk.readRealFile('a.txt')).toBe('')
  })

  it('call back from the event loop, and close what they opened, whether the truncate worked or not', async () => {
    const { fs } = await seeded('worker')
    const handles = countAsyncHandles()
    const order: string[] = []
    const done = new Promise<void>((resolve) => { fs.truncate('a.txt', 1, () => { order.push('callback'); resolve() }) })
    order.push('returned')
    await done
    expect(order).toEqual(['returned', 'callback'])
    await fs.promises.truncate('a.txt', 0)
    await rejectionOf(async () => { await fs.promises.truncate('a.txt', 1.5) })
    expect([handles.opened(), handles.closed()]).toEqual([3, 3])
  })

  it('fail as the open of Node fails: a missing file is ENOENT and a folder EISDIR, both naming open and the path', async () => {
    const { fs, disk } = await seeded('worker')
    await fs.promises.mkdir('folder')
    for (const name of ON_HOST) {
      const expected = shapeOf(thrownBy(() => { nodeFs.truncateSync(join(disk.root, name), 1) }), disk.root)
      expect(expected).toMatchObject({ syscall: 'open', path: name })
      expect(shapeOf(thrownBy(() => { fs.truncateSync(name, 1) }))).toEqual(expected)
      expect(shapeOf((await answerOf((done) => { fs.truncate(name, 1, done) }))[0] as Error)).toEqual(expected)
      expect(shapeOf(await rejectionOf(async () => { await fs.promises.truncate(name, 1) }))).toEqual(expected)
    }
  })

  it('refuse a descriptor as the path, as Node 24 does, and check the length, the callback and the path in Node\'s order', async () => {
    const { fs, disk } = await seeded('worker')
    const real = join(disk.root, 'a.txt')
    const fd = nodeFs.openSync(real, 'r+')
    try {
      const expected = shapeOf(thrownBy(() => { (nodeFs.truncateSync as Call)(fd, 1) }))
      expect(expected).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
      const shim = fs.openSync('a.txt', 'r+')
      const given = shapeOf(thrownBy(() => { (fs.truncateSync as Call)(shim, 1) })) as { message: string }
      expect(given).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
      expect(given.message).toMatch(/^The "path" argument must be of type string or an instance of Buffer or URL\. Received type number \(\d+\)$/)
      fs.closeSync(shim)
    } finally {
      nodeFs.closeSync(fd)
    }
    const combos: unknown[][] = [
      ['a.txt', 'x', () => {}],
      ['a.txt', 1.5, () => {}],
      ['a.txt', null, () => {}],
      ['a.txt', 1, 'not a function'],
      ['a.txt', 1],
      [undefined, 1, () => {}],
      [7, () => {}]
    ]
    for (const args of combos) {
      const expected = thrownBy(() => { (nodeFs.truncate as Call)(...args.map((arg) => arg === 'a.txt' ? real : arg)) })
      expect(expected, `Node's truncate(${args.map(String).join(', ')}) did not throw`).toBeDefined()
      expect(shapeOf(thrownBy(() => { (fs.truncate as Call)(...args) }))).toEqual(shapeOf(expected))
    }
  })

  it('the promise form checks the path first, and the length only after the file is open, as Node does', async () => {
    const { fs, disk } = await seeded('worker')
    const real = join(disk.root, 'a.txt')
    for (const args of [[undefined, 1], ['a.txt', 'x'], ['a.txt', 1.5], ['nope', 'x'], ['a.txt', null]]) {
      const expected = await rejectionOf(async () => await (nodeFs.promises.truncate as Call)(...args.map((arg) => arg === 'a.txt' ? real : arg === 'nope' ? join(disk.root, 'nope') : arg)) as Promise<unknown>)
      expect(shapeOf(await rejectionOf(async () => await (fs.promises.truncate as Call)(...args) as Promise<unknown>), disk.root), args.map(String).join(', '))
        .toEqual(shapeOf(expected, disk.root))
    }
    expect(await disk.readRealFile('a.txt')).toBe('hello world')
  })

  it('is a named export of fs/promises as well', async () => {
    const { disk } = await seeded('worker')
    const named = await import('../promises.js')
    await named.truncate('a.txt', 2)
    expect(await disk.readRealFile('a.txt')).toBe('he')
    expect(named.default.truncate).toBe(named.truncate)
  })
})

describe('truncateSync in a Worker', () => {
  it('cuts, pads and empties through the synchronous handle, and closes it', async () => {
    const { fs, disk } = await seeded('worker')
    fs.truncateSync('a.txt', 5)
    expect(await disk.readRealFile('a.txt')).toBe('hello')
    fs.truncateSync('a.txt', 7)
    expect(await disk.readRealFile('a.txt')).toBe('hello\0\0')
    fs.truncateSync('a.txt')
    expect(await disk.readRealFile('a.txt')).toBe('')
    await fs.promises.writeFile('a.txt', 'hello world')
    fs.truncateSync(Buffer.from('a.txt'), 3)
    expect(await disk.readRealFile('a.txt')).toBe('hel')
  })

  it('checks the length after the open, and the close still happens, as Node does', async () => {
    const { fs, disk } = await seeded('worker')
    const handles = countSyncHandles()
    for (const length of ['3', 1.5, null, 2 ** 53]) {
      const expected = shapeOf(thrownBy(() => { (nodeFs.truncateSync as Call)(join(disk.root, 'a.txt'), length) }))
      expect(expected).toBeDefined()
      expect(shapeOf(thrownBy(() => { (fs.truncateSync as Call)('a.txt', length) }))).toEqual(expected)
    }
    expect(await disk.readRealFile('a.txt')).toBe('hello world')
    expect([handles.opened(), handles.closed()]).toEqual([4, 4])
  })
})

describe('truncateSync on the page, where the twin has no handle', () => {
  it('writes an empty file for a length of 0 and rewrites the file for any other', async () => {
    const { fs, disk } = await seeded('page')
    fs.truncateSync('a.txt', 5)
    expect(await disk.readRealFile('a.txt')).toBe('hello')
    fs.truncateSync('a.txt', 8)
    expect(await disk.readRealFile('a.txt')).toBe('hello\0\0\0')
    fs.truncateSync('a.txt', -4)
    expect(await disk.readRealFile('a.txt')).toBe('')
    await fs.promises.writeFile('a.txt', 'hello world')
    fs.truncateSync('a.txt')
    expect(await disk.readRealFile('a.txt')).toBe('')
  })

  it('leaves a file alone when the length is its size', async () => {
    const { fs, disk } = await seeded('page')
    fs.truncateSync('a.txt', 11)
    expect(await disk.readRealFile('a.txt')).toBe('hello world')
  })

  it('takes a length above the cap on one synchronous call, and refuses one no buffer holds as out of space', async () => {
    const { fs, disk } = await seeded('page')
    // The write the browser is posted: here it lands as it is asked, as there is no other thread.
    vi.spyOn((globalThis as unknown as { orivon: { fs: typeof disk.orivon.fs } }).orivon.fs, 'writeFile').mockImplementation(async (path, data) => { nodeFs.writeFileSync(join(disk.root, path), data as Uint8Array) })
    fs.truncateSync('a.txt', 2 * 1024 * 1024 + 1)
    expect((await disk.orivon.fs.stat('a.txt')).size).toBe(2 * 1024 * 1024 + 1)
    expect(thrownBy(() => { fs.truncateSync('a.txt', 2 ** 40) })).toMatchObject({ code: 'ENOSPC', syscall: 'ftruncate' })
    fs.truncateSync('a.txt', 2 * 1024 * 1024)
    expect((await disk.orivon.fs.stat('a.txt')).size).toBe(2 * 1024 * 1024)
  })

  it('fails as the open of Node fails, and checks its arguments as Node does', async () => {
    const { fs, disk } = await seeded('page')
    await fs.promises.mkdir('folder')
    for (const name of ON_HOST) {
      expect(shapeOf(thrownBy(() => { fs.truncateSync(name, 1) }))).toEqual(shapeOf(thrownBy(() => { nodeFs.truncateSync(join(disk.root, name), 1) }), disk.root))
    }
    for (const length of ['3', 1.5, null]) {
      expect(shapeOf(thrownBy(() => { (fs.truncateSync as Call)('a.txt', length) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.truncateSync as Call)(join(disk.root, 'a.txt'), length) })))
    }
    expect(shapeOf(thrownBy(() => { (fs.truncateSync as Call)(undefined, 1) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.truncateSync as Call)(undefined, 1) })))
  })
})

describe('ftruncateSync on a descriptor from openSync', () => {
  it('cuts and empties the file, and the length is checked before the descriptor', async () => {
    const { fs, disk } = await seeded('worker')
    const fd = fs.openSync('a.txt', 'r+')
    fs.ftruncateSync(fd, 4)
    expect(await disk.readRealFile('a.txt')).toBe('hell')
    fs.ftruncateSync(fd, -3)
    expect(await disk.readRealFile('a.txt')).toBe('')
    await fs.promises.writeFile('a.txt', 'hello world')
    fs.ftruncateSync(fd)
    expect(await disk.readRealFile('a.txt')).toBe('')
    fs.closeSync(fd)
    for (const args of [[999, 'x'], [999, 1.5], ['x', 1], [-1, 1], [1.5, 1], [999, null], [999, 1], [undefined, 1]]) {
      expect(shapeOf(thrownBy(() => { (fs.ftruncateSync as Call)(...args) }))).toEqual(shapeOf(thrownBy(() => { (nodeFs.ftruncateSync as Call)(...args) })))
    }
  })

  // Node on Windows answers EPERM here; the shim answers as Node on Linux.
  it.skipIf(!HOST_IS_LINUX)('is EINVAL on a descriptor opened to read, as Node says it', async () => {
    const { fs, disk } = await seeded('worker')
    const real = nodeFs.openSync(join(disk.root, 'a.txt'), 'r')
    const expected = shapeOf(thrownBy(() => { nodeFs.ftruncateSync(real, 1) }))
    nodeFs.closeSync(real)
    expect(expected).toMatchObject({ code: 'EINVAL', syscall: 'ftruncate' })
    const fd = fs.openSync('a.txt', 'r')
    expect(shapeOf(thrownBy(() => { fs.ftruncateSync(fd, 1) }))).toEqual(expected)
    fs.closeSync(fd)
  })

  it('truncates a descriptor of the page as Node does, the file written back by path', async () => {
    const { fs, disk } = await seeded('page')
    expect(thrownBy(() => { fs.ftruncateSync(999, 1) })).toMatchObject({ code: 'EBADF', syscall: 'ftruncate' })
    const fd = fs.openSync('a.txt', 'r+')
    fs.ftruncateSync(fd, 2)
    fs.closeSync(fd)
    expect(nodeFs.statSync(join(disk.root, 'a.txt')).size).toBe(2)
  })
})
