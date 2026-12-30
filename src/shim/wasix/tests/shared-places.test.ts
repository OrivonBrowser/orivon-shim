// The places of open files a program's threads do something with by themselves (shared-reads.ts).

import { describe, expect, it, vi } from 'vitest'
import { LateWrites } from '../kernel/vfs/late-writes.js'
import { LOOK, PostedWrites, SharedReads, type TakesPosted } from '../shared-reads.js'

const taker = (): TakesPosted => ({ takePosted: () => {} })
const top = (value = 0) => (): number => value

/** The kernel's end of a block, and a thread's. */
function block (): { kernel: SharedReads, thread: SharedReads } {
  const kernel = new SharedReads(undefined, true)
  return { kernel, thread: new SharedReads(kernel.buffer, false, new PostedWrites(kernel.writes.buffer)) }
}

describe('the place of an open file', () => {
  it('asks the kernel until something is told of it', () => {
    const { kernel, thread } = block()
    const file = taker()
    const id = kernel.openPlace(file) as number
    kernel.putPlace(5, id)
    expect([thread.has(5), thread.has(4), thread.finds(5, LOOK.QUIET), thread.takes(5, 1, top())]).toEqual([true, false, false, 0])
    kernel.tell(id, LOOK.QUIET, 100)
    expect([thread.finds(5, LOOK.QUIET), thread.takes(5, 101, top()), thread.takes(5, 0, top())]).toEqual([true, 0, 0])
    // What two post at once, before the kernel has told of either, has to fit together.
    expect([thread.takes(5, 60, top()), thread.takes(5, 60, top()), thread.takes(5, 40, top()), thread.takes(5, 1, top())]).toEqual([id, 0, id, 0])
    expect(thread.slotOf(5)).toBeLessThan(0)
    expect(kernel.takerOf(id)).toBe(file)
    kernel.putPlace(5, undefined)
    expect([thread.has(5), thread.finds(5, LOOK.QUIET), thread.takes(5, 1, top())]).toEqual([false, false, 0])
  })

  it('takes no large write, and of an event counter one number that is not the largest', () => {
    const { kernel, thread } = block()
    const id = kernel.openPlace(taker()) as number
    kernel.putPlace(5, id)
    kernel.tell(id, LOOK.ASK, 1 << 20)
    expect([thread.takes(5, (1 << 14) + 1, top()), thread.takes(5, 1 << 14, top())]).toEqual([0, id])
    kernel.tell(id, LOOK.COUNTER, 8)
    expect([thread.takes(5, 8, top(0xff)), thread.takes(5, 4, top()), thread.takes(5, 8, top(0x7f))]).toEqual([0, 0, id])
  })

  it('is no other file\'s after it closed, though the numbers are used again', () => {
    const { kernel, thread } = block()
    const file = taker()
    const first = kernel.openPlace(file) as number
    kernel.putPlace(5, first)
    kernel.tell(first, LOOK.QUIET, 100)
    kernel.closePlace(first)
    expect([thread.finds(5, LOOK.QUIET), thread.takes(5, 1, top()), kernel.takerOf(first)]).toEqual([false, 0, undefined])
    for (let turn = 0; turn < 5000; turn++) {
      const id = kernel.openPlace(taker()) as number
      expect(id).not.toBe(first)
      kernel.tell(id, LOOK.QUIET, 100)
      expect([thread.finds(5, LOOK.QUIET), thread.takes(5, 1, top()), kernel.takerOf(first)]).toEqual([false, 0, undefined])
      kernel.closePlace(id)
    }
    // As many as there are, and then none until one is given back.
    const ids = Array.from({ length: 1024 }, () => kernel.openPlace(taker()) as number)
    expect(new Set(ids).size).toBe(1024)
    expect(kernel.openPlace(taker())).toBeUndefined()
    kernel.closePlace(ids[7] as number)
    expect(kernel.openPlace(taker())).toBeGreaterThan(0)
  })

  it('answers no look while a write is posted that is not done', () => {
    const { kernel, thread } = block()
    const id = kernel.openPlace(taker()) as number
    kernel.putPlace(5, id)
    kernel.tell(id, LOOK.QUIET, 100)
    const [posts, { writes }] = [thread.writes, kernel]
    expect([posts.next(), posts.next()]).toEqual([0, 1])
    posts.posted()
    expect([writes.underWay, thread.finds(5, LOOK.QUIET)]).toEqual([true, false])
    posts.posted()
    writes.done()
    expect(thread.finds(5, LOOK.QUIET)).toBe(false)
    writes.done()
    expect([writes.underWay, thread.finds(5, LOOK.QUIET)]).toEqual([false, true])
    posts.posted()
    writes.done(writes.count)
    expect(writes.underWay).toBe(false)
  })
})

describe('a write to a file that is still on its way to the store', () => {
  it('keeps messages from being posted before it is there', async () => {
    const { kernel, thread } = block()
    const id = kernel.openPlace(taker()) as number
    kernel.putPlace(5, id)
    kernel.tell(id, LOOK.QUIET, 100)
    const late = new LateWrites()
    late.told = (pending) => { kernel.writes.hold(pending) }
    let arrived = (): void => {}
    const send = vi.fn(async () => { await new Promise<void>((resolve) => { arrived = resolve }) })
    const file = {}
    expect(late.take(file, 0, Uint8Array.of(1), send, () => {})).toBe(true)
    expect(thread.takes(5, 1, top())).toBe(0)
    expect(late.take(file, 1, Uint8Array.of(2), send, () => {})).toBe(true)
    const flushed = late.flush()
    await vi.waitFor(() => { expect(send).toHaveBeenCalledTimes(1) })
    expect(thread.takes(5, 1, top())).toBe(0)
    arrived()
    await flushed
    expect(thread.takes(5, 1, top())).toBe(id)
  })
})
