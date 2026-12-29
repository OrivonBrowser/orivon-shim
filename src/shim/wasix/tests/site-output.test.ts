// What the kernel holds of a program's output (kernel/site-output.ts): the first bytes leave at once, small writes leave
// together, two streams keep their order, and the site's end that closes is told.

import { describe, expect, it } from 'vitest'
import { E } from '../kernel/errno.js'
import { Order, SiteOutput } from '../kernel/site-output.js'
import type { Call } from '../kernel/types.js'

/** A call that waits on what it is given, as a thread's does. */
const call = {
  wait: async (on: ReadonlyArray<{ onChange: (listener: () => void) => () => void }>, look: () => unknown) => {
    for (;;) {
      const found = look()
      if (found !== undefined) return found
      await new Promise<void>((resolve) => { const off = on[0]!.onChange(() => { off(); resolve() }) })
    }
  }
} as unknown as Call

function site (): { readonly pieces: string[], readonly sink: (name: string) => (data: Uint8Array) => Promise<void>, take: () => void } {
  const waiting: Array<() => void> = []
  const pieces: string[] = []
  return {
    pieces,
    sink: (name) => async (data) => {
      pieces.push(`${name}${data.length > 20 ? String(data.length) : new TextDecoder().decode(data)}`)
      await new Promise<void>((resolve) => { waiting.push(resolve) })
    },
    take: () => { waiting.shift()?.() }
  }
}
const turn = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve) }) }
const write = async (out: SiteOutput, text: string, dontWait = false): Promise<number> => {
  const data = new TextEncoder().encode(text)
  return await out.write(call, data.length, (from, to) => data.subarray(from, to), undefined, dontWait)
}

describe('what a program writes to the site', () => {
  it('leaves at once, and then what came meanwhile as one piece', async () => {
    const { pieces, sink, take } = site()
    const out = new SiteOutput(sink(''))
    for (const word of ['a', 'b', 'c']) expect(await write(out, word)).toBe(1)
    expect(pieces).toEqual(['a'])
    take()
    await turn()
    expect(pieces).toEqual(['a', 'bc'])
  })

  it('keeps the order of two streams', async () => {
    const { pieces, sink } = site()
    const order = new Order()
    const [one, two] = [new SiteOutput(sink('1:'), order), new SiteOutput(sink('2:'), order)]
    for (const word of ['a', 'b', 'c']) await write(one, word)
    await write(two, 'd')
    await write(two, 'e')
    await write(one, 'f')
    one.flush()
    expect(pieces).toEqual(['1:a', '1:bc', '2:d', '2:e', '1:f'])
  })

  it('waits for room once 128 KiB are held, and a write that may not wait says so', async () => {
    const { pieces, sink, take } = site()
    const out = new SiteOutput(sink(''))
    expect(await write(out, 'x'.repeat(200_000), true)).toBe(1 << 17)
    await expect(write(out, 'y', true)).rejects.toMatchObject({ errno: E.AGAIN })
    expect(out.hasRoom).toBe(false)
    const edge = out.outputEdge
    let done = false
    const waits = write(out, 'z'.repeat(70_000)).then((count) => { done = true; return count })
    await turn()
    expect(done).toBe(false)
    take()
    await turn()
    expect(out.outputEdge).toBeGreaterThan(edge)
    take()
    expect(await waits).toBe(70_000)
    expect(pieces.slice(0, 2)).toEqual(['65536', '65536'])
  })

  it('fails once the site reads no more: with ECONNRESET where bytes were left, then with EPIPE', async () => {
    const { sink, take } = site()
    const [left, taken] = [new SiteOutput(sink('')), new SiteOutput(sink(''))]
    await write(left, 'a')
    left.breakOff()
    await expect(write(left, 'b')).rejects.toMatchObject({ errno: E.CONNRESET })
    await expect(write(left, 'b')).rejects.toMatchObject({ errno: E.PIPE })
    take()
    taken.breakOff()
    await expect(write(taken, 'b')).rejects.toMatchObject({ errno: E.PIPE })
  })

  it('tells what the kernel said itself as taken when the site has it, or never will', async () => {
    const { pieces, sink, take } = site()
    const out = new SiteOutput(sink(''))
    await write(out, 'a')
    const said = out.post(new TextEncoder().encode('echo'))
    take()
    await turn()
    expect(pieces).toEqual(['a', 'echo'])
    take()
    await said
    await write(out, 'b')
    const lost = out.post(new TextEncoder().encode('one'))
    out.breakOff()
    await lost
  })
})
