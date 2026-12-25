// The two ends of a pipe past stderr, joined without a Worker: what one end is told of the other closing, and what a
// write waits for.

import { describe, expect, it } from 'vitest'
import { PipeEnd, type PipeFrames } from '../extra-pipe.js'

/** Two ends, each hearing the other a turn later, as over a message channel. */
function pair (): [PipeEnd, PipeEnd] {
  const ends: PipeEnd[] = []
  const to = (at: number): PipeFrames => ({
    data: (data) => { queueMicrotask(() => { ends[at]?.receive(data) }) },
    ack: (bytes) => { queueMicrotask(() => { ends[at]?.acked(bytes) }) },
    closed: () => { queueMicrotask(() => { ends[at]?.broken() }) }
  })
  ends.push(new PipeEnd(to(1)), new PipeEnd(to(0)))
  return ends as [PipeEnd, PipeEnd]
}

const EPIPE = { code: 'EPIPE', errno: -32, syscall: 'write' }

describe('a pipe past stderr', () => {
  it('fails the write that waits and every later one once the other end reads no more, and carries the other way still', async () => {
    const [parent, child] = pair()
    const waiting = parent.write(new Uint8Array(300_000))
    child.refuse()
    await expect(waiting).rejects.toMatchObject(EPIPE)
    await expect(parent.write(new Uint8Array(1))).rejects.toMatchObject(EPIPE)
    await child.write(Uint8Array.of(7))
    expect(await parent.read()).toEqual(Uint8Array.of(7))
  })

  it('drops what waits, with no failure, when the other end\'s process has ended', async () => {
    const [parent] = pair()
    const waiting = parent.write(new Uint8Array(300_000))
    parent.close()
    await waiting
    expect(await parent.read()).toHaveLength(0)
  })

  it('reads the end only where the other end wrote it, never for an empty write', async () => {
    const [parent, child] = pair()
    await parent.write(new Uint8Array(0))
    await parent.write(Uint8Array.of(1, 2, 3))
    parent.end()
    expect(await child.read(2)).toEqual(Uint8Array.of(1, 2))
    expect(await child.read()).toEqual(Uint8Array.of(3))
    expect(await child.read()).toHaveLength(0)
  })

  it('waits for no reader once nobody reads', async () => {
    const [parent] = pair()
    parent.unpaced()
    await parent.write(new Uint8Array(300_000))
    await parent.write(new Uint8Array(300_000))
  })
})
