// `buffer.INSPECT_MAX_BYTES` is how many bytes `<Buffer ...>` lists before it says "... N more bytes". The class is installed by
// whichever comes first: the `buffer` module in a tab and a Worker, `bundler/frame-globals.ts` in the frame of a hidden window,
// which the `buffer` module then adopts. The setting must reach an `inspect` in either order.

import { createRequire } from 'node:module'
import nodeBuffer from 'node:buffer'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

type BufferClass = typeof Buffer

/** What Node prints for `bytes` with its own `INSPECT_MAX_BYTES` at `max`. */
function nodeShows (max: number, bytes: number[]): string {
  const before = nodeBuffer.INSPECT_MAX_BYTES
  nodeBuffer.INSPECT_MAX_BYTES = max
  try {
    return inspect(nodeBuffer.Buffer.from(bytes))
  } finally {
    nodeBuffer.INSPECT_MAX_BYTES = before
  }
}

afterEach(() => { vi.unstubAllGlobals() })

/** A class of the buffer package no one has touched, as a page or a frame evaluates it. */
function freshPackageClass (): BufferClass {
  const require = createRequire(import.meta.url)
  const path = require.resolve('buffer/')
  const evaluated = require.cache[path]
  delete require.cache[path]
  const { Buffer: fresh } = require('buffer/') as { Buffer: BufferClass }
  require.cache[path] = evaluated
  return fresh
}

/** The `buffer` module over a fresh class, the class installed first by the frame's globals or not. */
async function moduleOver (order: 'tab' | 'frame'): Promise<{ PageClass: BufferClass, setting: { INSPECT_MAX_BYTES: number } }> {
  vi.resetModules()
  const PageClass = freshPackageClass()
  vi.stubGlobal('Buffer', PageClass)
  const installer = await import('../buffer-node.js')
  if (order === 'frame') installer.installNodeBuffer(PageClass as unknown as Parameters<typeof installer.installNodeBuffer>[0])
  const loaded = await import('../buffer.js')
  expect(loaded.Buffer.prototype).toBe(PageClass.prototype)
  return { PageClass, setting: loaded.default as unknown as { INSPECT_MAX_BYTES: number } }
}

describe.each([['tab and Worker', 'tab'], ['frame', 'frame']] as const)('buffer.INSPECT_MAX_BYTES in a %s', (_where, order) => {
  it("is 50 and decides where `<Buffer ...>` stops listing, as Node's does", async () => {
    const { PageClass, setting } = await moduleOver(order)
    expect(setting.INSPECT_MAX_BYTES).toBe(50)
    expect(inspect(PageClass.alloc(52, 1))).toBe(nodeShows(50, new Array<number>(52).fill(1)))

    setting.INSPECT_MAX_BYTES = 2
    expect(setting.INSPECT_MAX_BYTES).toBe(2)
    expect(inspect(PageClass.from([1, 2, 3, 4, 5]))).toBe('<Buffer 01 02 ... 3 more bytes>')
    expect(inspect(PageClass.from([1, 2, 3, 4, 5]))).toBe(nodeShows(2, [1, 2, 3, 4, 5]))
    setting.INSPECT_MAX_BYTES = 0
    expect(inspect(PageClass.from([1]))).toBe(nodeShows(0, [1]))
  })

  it('refuses what is not a number, as Node\'s does, and leaves the setting alone', async () => {
    const { PageClass, setting } = await moduleOver(order)
    expect(() => { setting.INSPECT_MAX_BYTES = 'x' as never }).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
    expect(() => { setting.INSPECT_MAX_BYTES = -1 }).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }) as Error)
    expect(setting.INSPECT_MAX_BYTES).toBe(50)
    expect(inspect(PageClass.alloc(52, 1))).toContain('... 2 more bytes>')
  })
})
