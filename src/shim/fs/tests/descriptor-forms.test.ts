// `fs.read`, `fs.readSync`, `fs.write` and `fs.writeSync` take the argument forms Node 24 takes (a positional list, an options
// object in place of `offset`, `length` and `position`, a missing buffer, a string to write, a bigint position), with the
// defaults of each and the checks in Node's order and words. Every case here runs on the running Node's own `fs` and on the
// shim's over a real directory, and the two outcomes (what came back, what the file holds after, or the error's name, code and
// message) must be equal.

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { hexOf, nodeScratch, outcomeOf, outcomeOfCallback, type Outcome } from './support/beside-node.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

interface FsLike {
  openSync: (path: string, flags: string) => number
  closeSync: (fd: number) => void
  open: (path: string, flags: string, callback: (error: Error | null, fd: number) => void) => void
  close: (fd: number, callback: (error: Error | null) => void) => void
  readSync: (...args: unknown[]) => number
  writeSync: (...args: unknown[]) => number
  read: (...args: unknown[]) => void
  write: (...args: unknown[]) => void
  readFileSync: (path: string, encoding: string) => string
  writeFileSync: (path: string, data: string) => void
}

interface Side { readonly fs: FsLike, readonly file: string }

let disk: RealDiskFs | undefined
let scratch: ReturnType<typeof nodeScratch> | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  scratch?.cleanup()
  scratch = undefined
})

const SEED = '0123456789'

/** Node, and the shim in a Worker (which has every synchronous call), each over its own directory holding `data.txt`. */
async function bothSides (): Promise<{ node: Side, shim: Side }> {
  scratch = nodeScratch()
  disk = await createRealDiskFs()
  ;(globalThis as GlobalWithOrivon).orivon = { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as unknown as Orivon
  const shimFs = await import('../fs.js') as unknown as FsLike
  const node: Side = { fs: nodeFs as unknown as FsLike, file: join(scratch.dir, 'data.txt') }
  const shim: Side = { fs: shimFs, file: 'data.txt' }
  for (const side of [node, shim]) side.fs.writeFileSync(side.file, SEED)
  return { node, shim }
}

/**
 * Runs `scenario` once on each side, each case on a descriptor of its own, and holds the two outcomes equal. The shim keeps two
 * descriptor tables, so the callback calls run on a descriptor from `open` and the synchronous ones on one from `openSync`.
 */
async function sameOnBoth (scenario: (side: Side, fd: number) => Promise<Outcome> | Outcome, family: 'sync' | 'async' = 'sync'): Promise<Outcome> {
  const { node, shim } = await bothSides()
  const run = async (side: Side): Promise<Outcome> => {
    const fd = family === 'sync'
      ? side.fs.openSync(side.file, 'r+')
      : await new Promise<number>((resolve, reject) => { side.fs.open(side.file, 'r+', (error, opened) => { if (error !== null) reject(error); else resolve(opened) }) })
    try {
      return await scenario(side, fd)
    } finally {
      if (family === 'sync') side.fs.closeSync(fd)
      else await new Promise<void>((resolve) => { side.fs.close(fd, () => { resolve() }) })
    }
  }
  const onNode = await run(node)
  const onShim = await run(shim)
  expect(onShim).toEqual(onNode)
  return onNode
}

const pad = (size = 6): Buffer => Buffer.alloc(size, 0x2e)

describe('fs.readSync', () => {
  const cases: Array<[string, (fd: number) => unknown[]]> = [
    ['(fd, buffer): the whole buffer, from where the descriptor is', (fd) => [fd, pad()]],
    ['(fd, buffer, offset)', (fd) => [fd, pad(), 2]],
    ['(fd, buffer, offset, length)', (fd) => [fd, pad(), 2, 3]],
    ['(fd, buffer, offset, length, position)', (fd) => [fd, pad(), 2, 3, 4]],
    ['a position of -1 is the descriptor\'s own', (fd) => [fd, pad(), 0, 4, -1]],
    ['a bigint position', (fd) => [fd, pad(), 0, 4, 2n]],
    ['a bigint position of -1n', (fd) => [fd, pad(), 0, 4, -1n]],
    ['a bigint position past every file reads nothing', (fd) => [fd, pad(), 0, 4, 2n ** 60n]],
    ['a bigint position too large for the file system is out of range', (fd) => [fd, pad(), 0, 4, 2n ** 64n]],
    ['(fd, buffer, options)', (fd) => [fd, pad(), { offset: 1, length: 3, position: 2 }]],
    ['(fd, buffer, {}): every default', (fd) => [fd, pad(), {}]],
    ['(fd, buffer, null) is the same', (fd) => [fd, pad(), null]],
    ['(fd, buffer, options) with a length only', (fd) => [fd, pad(), { length: 2 }]],
    ['(fd, buffer, options) with an offset only reads up to the end of the buffer', (fd) => [fd, pad(), { offset: 4 }]],
    ['an undefined offset and length with a position', (fd) => [fd, pad(), undefined, undefined, 3]],
    ['a length of 0 reads nothing', (fd) => [fd, pad(), 0, 0]],
    ['an empty buffer with no length reads nothing', (fd) => [fd, Buffer.alloc(0)]],
    ['an empty buffer with a length is refused', (fd) => [fd, Buffer.alloc(0), 0, 1]],
    ['a length past the buffer', (fd) => [fd, pad(), 0, 20]],
    ['an offset and length past the buffer', (fd) => [fd, pad(), 4, 4]],
    ['a negative offset', (fd) => [fd, pad(), -1, 2]],
    ['a negative length', (fd) => [fd, pad(), 0, -2]],
    ['a fractional offset', (fd) => [fd, pad(), 1.5, 2]],
    ['an offset that is no number', (fd) => [fd, pad(), '1', 2]],
    ['a position that is no number', (fd) => [fd, pad(), 0, 4, 'x']],
    ['a fractional position', (fd) => [fd, pad(), 0, 4, 1.5]],
    ['a position below -1', (fd) => [fd, pad(), 0, 4, -2]],
    ['a string for a buffer', (fd) => [fd, 'text']],
    ['no buffer at all', (fd) => [fd]],
    ['an Int32Array reads into its bytes', (fd) => [fd, new Int32Array(2)]],
    ['a DataView reads into its bytes', (fd) => [fd, new DataView(new ArrayBuffer(4)), 1, 2, 3]],
    ['an options object that is no object', (fd) => [fd, pad(), 5, 0]]
  ]

  for (const [name, args] of cases) {
    it(`${name}: the call and the buffer after it are Node's`, async () => {
      await sameOnBoth((side, fd) => {
        const made = args(fd)
        const outcome = outcomeOf(() => side.fs.readSync(...made))
        const buffer = made[1]
        return 'value' in outcome && ArrayBuffer.isView(buffer) ? { value: [outcome.value, hexOf(buffer)] } : outcome
      })
    })
  }

  it('checks the descriptor before the buffer', async () => {
    for (const fd of [-1, 1.5, '1', null, 2 ** 31, Number.NaN]) {
      await sameOnBoth((side) => outcomeOf(() => side.fs.readSync(fd, pad())))
    }
  })

  it('answers EBADF for a descriptor that is not open', async () => {
    await sameOnBoth((side) => outcomeOf(() => side.fs.readSync(9999, pad())))
  })
})

describe('fs.read', () => {
  const cases: Array<[string, (fd: number) => unknown[]]> = [
    ['(fd, buffer, offset, length, position, callback)', (fd) => [fd, pad(), 1, 4, 2]],
    ['(fd, buffer, offset, length, null, callback) from where the descriptor is', (fd) => [fd, pad(), 0, 4, null]],
    ['a bigint position', (fd) => [fd, pad(), 0, 3, 5n]],
    ['(fd, buffer, options, callback)', (fd) => [fd, pad(), { offset: 2, length: 2, position: 6 }]],
    ['(fd, buffer, null, callback)', (fd) => [fd, pad(), null]],
    ['(fd, options, callback) with a buffer in the options', (fd) => [fd, { buffer: pad(), length: 3, position: 1 }]],
    ['(fd, options, callback) with no buffer: one of 16 KiB is made', (fd) => [fd, { position: 3 }]],
    ['(fd, callback): a buffer of 16 KiB is made', (fd) => [fd]],
    ['(fd, buffer, callback)', (fd) => [fd, pad()]],
    ['(fd, null, callback)', (fd) => [fd, null]],
    ['a length past the buffer fails from the call itself', (fd) => [fd, pad(), 0, 99, 0]],
    ['a bad position fails from the call itself', (fd) => [fd, pad(), 0, 2, 'x']],
    ['a string for a buffer', (fd) => [fd, 'text', 0, 2, 0]]
  ]

  for (const [name, args] of cases) {
    it(`${name}: what the callback hears is Node's`, async () => {
      await sameOnBoth(async (side, fd) => {
        const made = args(fd)
        const outcome = await outcomeOfCallback((done) => { side.fs.read(...made, done) })
        if (!('value' in outcome)) return outcome
        const [bytesRead, buffer] = outcome.value as [number, ArrayBufferView]
        return { value: [bytesRead, buffer.byteLength, hexOf(buffer).slice(0, 24)] }
      }, 'async')
    })
  }

  it('refuses a call with no callback before it reads anything', async () => {
    await sameOnBoth((side, fd) => outcomeOf(() => { side.fs.read(fd, pad(), 0, 2, 0) }), 'async')
    await sameOnBoth((side, fd) => outcomeOf(() => { side.fs.read(fd, pad(), 0, 2, 0, 'not a function') }), 'async')
  })

  it('answers EBADF for a descriptor that is not open', async () => {
    await sameOnBoth(async (side) => await outcomeOfCallback((done) => { side.fs.read(9999, pad(), 0, 2, 0, done) }), 'async')
  })
})

describe('fs.writeSync', () => {
  /** The bytes written, and the file after: a write that failed leaves the seed. */
  function afterWrite (side: Side, call: () => unknown): Outcome {
    const outcome = outcomeOf(call)
    const content = side.fs.readFileSync(side.file, 'latin1')
    return 'value' in outcome ? { value: [outcome.value, content] } : outcome
  }

  const cases: Array<[string, (fd: number) => unknown[]]> = [
    ['(fd, buffer): all of it, from where the descriptor is', (fd) => [fd, Buffer.from('abc')]],
    ['(fd, buffer, offset)', (fd) => [fd, Buffer.from('abcdef'), 2]],
    ['(fd, buffer, offset, length)', (fd) => [fd, Buffer.from('abcdef'), 2, 3]],
    ['(fd, buffer, offset, length, position)', (fd) => [fd, Buffer.from('abcdef'), 1, 3, 5]],
    ['(fd, buffer, null, null, position) ', (fd) => [fd, Buffer.from('abc'), null, null, 4]],
    ['(fd, buffer, options)', (fd) => [fd, Buffer.from('abcdef'), { offset: 1, length: 2, position: 7 }]],
    ['(fd, buffer, {}): every default', (fd) => [fd, Buffer.from('abc'), {}]],
    ['(fd, buffer, null): every default', (fd) => [fd, Buffer.from('abc'), null]],
    ['(fd, buffer, options) with a position only', (fd) => [fd, Buffer.from('abc'), { position: 8 }]],
    ['(fd, string)', (fd) => [fd, 'xyz']],
    ['(fd, string, position)', (fd) => [fd, 'xyz', 6]],
    ['(fd, string, position, encoding)', (fd) => [fd, '4142', 2, 'hex']],
    ['(fd, string, null, encoding)', (fd) => [fd, 'QUJD', null, 'base64']],
    ['a string with a position that is no number is written where the descriptor is', (fd) => [fd, 'xyz', 'no']],
    ['an odd-length hex string', (fd) => [fd, 'abc', 0, 'hex']],
    ['an offset past the buffer', (fd) => [fd, Buffer.from('abc'), 9]],
    ['a length past the buffer', (fd) => [fd, Buffer.from('abc'), 1, 9]],
    ['a negative length', (fd) => [fd, Buffer.from('abc'), 0, -1]],
    ['a fractional offset', (fd) => [fd, Buffer.from('abc'), 0.5]],
    ['an offset that is no number', (fd) => [fd, Buffer.from('abc'), 'x']],
    ['a number for data', (fd) => [fd, 5]],
    ['an Int16Array writes its bytes', (fd) => [fd, new Int16Array([0x4241, 0x4443])]],
    ['an empty buffer writes nothing', (fd) => [fd, Buffer.alloc(0)]]
  ]

  for (const [name, args] of cases) {
    it(`${name}: the count and the file after it are Node's`, async () => {
      await sameOnBoth((side, fd) => afterWrite(side, () => side.fs.writeSync(...args(fd))))
    })
  }

  it('checks the descriptor first and answers EBADF for one that is not open', async () => {
    await sameOnBoth((side) => outcomeOf(() => side.fs.writeSync(-1, Buffer.from('a'))))
    await sameOnBoth((side) => outcomeOf(() => side.fs.writeSync(9999, Buffer.from('a'))))
  })
})

describe('fs.write', () => {
  async function afterWrite (side: Side, args: unknown[]): Promise<Outcome> {
    const outcome = await outcomeOfCallback((done) => { side.fs.write(...args, done) })
    const content = side.fs.readFileSync(side.file, 'latin1')
    if (!('value' in outcome)) return outcome
    const [written, given] = outcome.value as [number, unknown]
    return { value: [written, typeof given === 'string' ? given : ArrayBuffer.isView(given) ? hexOf(given) : given, content] }
  }

  const cases: Array<[string, (fd: number) => unknown[]]> = [
    ['(fd, buffer, callback)', (fd) => [fd, Buffer.from('abc')]],
    ['(fd, buffer, offset, callback)', (fd) => [fd, Buffer.from('abcdef'), 3]],
    ['(fd, buffer, offset, length, callback)', (fd) => [fd, Buffer.from('abcdef'), 1, 2]],
    ['(fd, buffer, offset, length, position, callback)', (fd) => [fd, Buffer.from('abcdef'), 1, 2, 6]],
    ['(fd, buffer, options, callback)', (fd) => [fd, Buffer.from('abcdef'), { offset: 2, length: 3, position: 5 }]],
    ['(fd, buffer, {}, callback)', (fd) => [fd, Buffer.from('abc'), {}]],
    ['(fd, string, callback)', (fd) => [fd, 'xyz']],
    ['(fd, string, position, callback)', (fd) => [fd, 'xyz', 7]],
    ['(fd, string, position, encoding, callback)', (fd) => [fd, '4142', 1, 'hex']],
    ['an odd-length hex string fails from the call itself', (fd) => [fd, 'abc', 0, 'hex']],
    ['an offset past the buffer fails from the call itself', (fd) => [fd, Buffer.from('abc'), 9, 1, 0]],
    ['a number for data fails from the call itself', (fd) => [fd, 5]]
  ]

  for (const [name, args] of cases) {
    it(`${name}: what the callback hears and the file after it are Node's`, async () => {
      await sameOnBoth(async (side, fd) => await afterWrite(side, args(fd)), 'async')
    })
  }

  it('refuses a call with no callback before it writes anything', async () => {
    await sameOnBoth((side, fd) => outcomeOf(() => { side.fs.write(fd, Buffer.from('abc'), 0, 2, 0) }), 'async')
    await sameOnBoth((side, fd) => outcomeOf(() => { side.fs.write(fd, 'abc') }), 'async')
  })
})
