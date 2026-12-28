// A stream nobody closed gives the engine's memory back when its handle is collected, as Node frees the C++ object.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectGarbage } from '../../tests/support/collect-garbage.js'
import { ZstdEngine } from '../engine.js'
import { ZstdHandle } from '../handle.js'

afterEach(() => { vi.restoreAllMocks() })

const start = (compress: boolean): ZstdHandle => {
  const handle = new ZstdHandle(compress)
  handle.init(new Uint32Array(0), undefined, new Uint32Array(2), () => {}, undefined)
  return handle
}

describe('a zstd handle', () => {
  it.each([true, false])('frees what it holds once collected (compressing: %s)', async (compress) => {
    const free = vi.spyOn(ZstdEngine.prototype, 'free')
    for (let i = 0; i < 4; i++) start(compress)
    await collectGarbage()
    await vi.waitFor(() => expect(free.mock.calls.filter(([pointer]) => pointer !== 0).length).toBe(4))
  })

  it('frees once when it was closed', async () => {
    const free = vi.spyOn(ZstdEngine.prototype, 'free')
    start(true).close()
    await collectGarbage()
    expect(free.mock.calls.filter(([pointer]) => pointer !== 0).length).toBe(1)
  })
})
