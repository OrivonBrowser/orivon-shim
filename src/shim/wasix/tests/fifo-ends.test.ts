// The ends of a named pipe: what was written stays while either end is open.

import { describe, expect, it } from 'vitest'
import { E } from '../kernel/errno.js'
import { FifoNode, openFifo } from '../kernel/vfs/fifo.js'
import { FDFLAG_NONBLOCK } from '../kernel/stream.js'
import { errnoOf, testCall } from './support/kernel-call.js'

const bytes = new TextEncoder().encode('one\ntwo\n')
const open = async (node: FifoNode): ReturnType<typeof openFifo> => await openFifo(node, testCall(), true, false, FDFLAG_NONBLOCK)

describe('a named pipe whose last reader closes', () => {
  it('keeps what a writer still connected had written, for the next reader', async () => {
    const node = new FifoNode()
    const call = testCall()
    const first = await openFifo(node, call, true, false, FDFLAG_NONBLOCK)
    const writer = await openFifo(node, call, false, true, FDFLAG_NONBLOCK)
    await writer.write(call, bytes)
    expect((await first.read(call, 4)).length).toBe(4)
    first.release()
    expect(await errnoOf(async () => await writer.write(call, bytes))).toBe(E.PIPE)
    const second = await open(node)
    expect(new TextDecoder().decode(await second.read(call, 100))).toBe('two\n')
    second.release()
    writer.release()
  })

  it('drops it once the last writer has gone too', async () => {
    const node = new FifoNode()
    const call = testCall()
    const reader = await openFifo(node, call, true, false, FDFLAG_NONBLOCK)
    const writer = await openFifo(node, call, false, true, FDFLAG_NONBLOCK)
    await writer.write(call, bytes)
    reader.release()
    writer.release()
    const next = await open(node)
    expect((await next.read(call, 100)).length).toBe(0)
    next.release()
  })
})
