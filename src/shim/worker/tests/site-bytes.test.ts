// A program read from its site and checked piece by piece while it comes (site-bytes.ts).

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { programBytes, type Sums } from '../site-bytes.js'

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const bytes = Uint8Array.from({ length: 1000 }, (_, at) => at & 0xff)
const sumsOf = (size: number): Sums => ({ length: bytes.length, size, sha256: Array.from({ length: Math.ceil(bytes.length / size) }, (_, at) => sha256(bytes.subarray(at * size, (at + 1) * size))) })
const from = { urls: ['https://app.test/p.wasm'], sha256: sha256(bytes) }

/** Every request is answered with `parts`, one after another, and then the end, or an error where `breaks`. */
function answers (parts: readonly Uint8Array[], breaks = false): void {
  vi.stubGlobal('fetch', async () => {
    const left = [...parts]
    return new Response(new ReadableStream({
      pull: async (to) => {
        await new Promise((resolve) => { setTimeout(resolve, 1) })
        const next = left.shift()
        if (next !== undefined) to.enqueue(next.slice())
        else if (breaks) to.error(new TypeError('the line broke'))
        else to.close()
      }
    }))
  })
}
afterEach(() => { vi.unstubAllGlobals() })

describe('a program checked while it comes', () => {
  it.each([1, 7, 300, 1000, 5000])('is the bytes, in shared memory, whatever pieces of %i they are named in and come in', async (size) => {
    answers([bytes.subarray(0, 1), bytes.subarray(1, 299), bytes.subarray(299, 700), bytes.subarray(700)])
    const seen: number[] = []
    const read = await programBytes({ ...from, sums: sumsOf(size), arrived: (length) => { seen.push(length) } }, 'p')
    expect(Buffer.from(read).equals(Buffer.from(bytes))).toBe(true)
    expect(read.buffer).toBeInstanceOf(SharedArrayBuffer)
    expect(seen).toEqual([1, 298, 401, 300])
  })

  it('says why where a digest cannot be made, and leaves no refusal that nobody hears', async () => {
    const unheard: unknown[] = []
    const hear = (reason: unknown): void => { unheard.push(reason) }
    process.on('unhandledRejection', hear)
    try {
      const digest = async (): Promise<string> => { throw new RangeError('no memory') }
      answers([bytes.subarray(0, 500), bytes.subarray(500)])
      await expect(programBytes({ ...from, sums: sumsOf(100), digest }, 'p')).rejects.toThrow('no memory')
      answers([bytes.subarray(0, 500)], true)
      await expect(programBytes({ ...from, sums: sumsOf(100), digest }, 'p')).rejects.toThrow('the line broke')
      await new Promise((resolve) => { setTimeout(resolve, 20) })
      expect(unheard).toEqual([])
    } finally { process.off('unhandledRejection', hear) }
  })

  it('is refused where the list names more bytes than any memory holds', async () => {
    answers([bytes])
    await expect(programBytes({ ...from, sums: { length: Number.MAX_SAFE_INTEGER, size: Number.MAX_SAFE_INTEGER, sha256: [sha256(bytes)] } }, 'p')).rejects.toThrow()
  })
})
