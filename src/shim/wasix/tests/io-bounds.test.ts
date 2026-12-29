// The bounds and the grace, driven without a program: what a family's pipes and sockets may hold between them, how
// small writes are queued, how long a closed socket waits for a peer that takes nothing, and what a long name costs.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TcpSocket } from '../../../contracts/handles.js'
import { ResolvedNames, parseAddress } from '../../wasi-p2/addresses.js'
import { releaseBehindWrites, STALL_MS } from '../../wasi-p2/release.js'
import { Conduit } from '../kernel/waiting/conduit.js'
import { Budget } from '../kernel/budget.js'
import { ByteQueue } from '../kernel/bytes.js'
import { waitFor } from '../kernel/call.js'
import { systemCalls } from '../kernel/calls/system.js'
import { E } from '../kernel/errno.js'
import { LIMITS } from '../kernel/limits.js'
import { Connection } from '../kernel/sockets/connection.js'
import type { Call } from '../kernel/types.js'
import { createPipe } from '../kernel/waiting/pipe.js'

function fakeCall (): Call {
  const thread = { ended: false, channel: { hasFlag: () => false }, waits: new Set<(reason: Error) => void>() }
  return { kernel: {}, process: {}, thread, wait: (sources: Iterable<never>, check: () => never) => waitFor(thread, sources, check) } as unknown as Call
}

describe('what a family holds between its pipes', () => {
  it('stops a writer whose own pipe has room, and lets it go on when another is read', async () => {
    const budget = new Budget(100_000)
    const call = fakeCall()
    const [first, one] = createPipe(budget)
    const [, two] = createPipe(budget)
    expect(await one.write(call, new Uint8Array(60_000))).toBe(60_000)
    two.flags = 4
    expect(await two.write(call, new Uint8Array(60_000))).toBe(40_000)
    expect(two.readiness().writable).toBe(false)
    await expect(two.write(call, new Uint8Array(1))).rejects.toMatchObject({ errno: E.AGAIN })
    two.flags = 0
    const waiting = two.write(call, new Uint8Array(10_000))
    let woken = false
    two.onChange(() => { woken = true })
    await first.read(call, 60_000)
    expect(await waiting).toBe(10_000)
    expect(woken).toBe(true)
  })

  it('is given back when a pipe is closed with bytes in it', async () => {
    const budget = new Budget(100_000)
    const [reading, writing] = createPipe(budget)
    await writing.write(fakeCall(), new Uint8Array(5000))
    await writing.release()
    await reading.release()
    expect(budget.used).toBe(0)
  })
})

describe('small writes', () => {
  it('join into one chunk and come out in order', () => {
    const queue = new ByteQueue()
    for (let i = 0; i < 10_000; i++) queue.push(Uint8Array.of(i % 251))
    queue.take(1)
    queue.push(Uint8Array.of(7))
    const out = queue.take(20_000)
    expect(out.length).toBe(10_000)
    expect([out[0], out[9998], out[9999]]).toEqual([1, 9999 % 251, 7])
  })

  it('come out as they went in, whatever is done with what was taken', () => {
    const queue = new ByteQueue()
    let state = 1
    const random = (below: number): number => { state = (state * 48271) % 2147483647; return state % below }
    let [written, read] = [0, 0]
    for (let round = 0; round < 4000; round++) {
      const data = Uint8Array.from({ length: random(4) === 0 ? 4096 + random(3) * 100 : random(700) }, (_, n) => (written + n) % 251)
      queue.push(data)
      written += data.length
      data.fill(255)
      const peeked = queue.take(random(5000), true)
      const taken = queue.take(random(2) === 0 ? queue.length : random(5000))
      for (const [part, times] of [[peeked, 0], [taken, 1]] as const) {
        expect(part.every((byte, n) => byte === (read + n) % 251)).toBe(true)
        read += part.length * times
        // Whoever took it may write in it.
        part.fill(254)
      }
      expect(queue.length).toBe(written - read)
    }
  })
})

/** A socket whose writes are taken one every `every` ms, or never. */
function slow (every: number | undefined): { handle: TcpSocket, taken: () => number, events: string[] } {
  let taken = 0
  const events: string[] = []
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => {
      await new Promise<void>((resolve) => { if (every !== undefined) setTimeout(resolve, every) })
      taken += chunk.length
    },
    close: () => { events.push('end') },
    abort: () => { events.push('reset') }
  })
  const handle = { id: 'outside', writable, readable: new ReadableStream(), close: async () => { events.push('closed') } }
  return { handle: handle as unknown as TcpSocket, taken: () => taken, events }
}

describe('a family whose buffers are full', () => {
  it('still lets each pipe and socket hold a little of its own', () => {
    const budget = new Budget()
    budget.take(budget.most)
    const pipe = new Conduit(false, budget)
    expect(pipe.put(new Uint8Array(LIMITS.writePieceBytes))).toBe(LIMITS.ownBufferBytes)
    expect(pipe.put(new Uint8Array(1))).toBe(0)
    const socket = new Connection(slow(undefined).handle, { receive: () => 65_536, send: () => 1 << 18, budget, onInput: () => {}, onRoom: () => {} })
    expect(socket.write(new Uint8Array(LIMITS.writePieceBytes))).toBe(LIMITS.ownBufferBytes)
    expect(socket.write(new Uint8Array(1))).toBe(0)
  })
})

describe('a closed socket', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  const open = (handle: TcpSocket): Connection => new Connection(handle, { receive: () => 65_536, send: () => 1 << 22, budget: new Budget(), onInput: () => {}, onRoom: () => {} })

  it('sends all of it to a peer that pauses for less than the grace again and again', async () => {
    const { handle, taken, events } = slow(8000)
    const connection = open(handle)
    const size = LIMITS.writePieceBytes * 5
    connection.write(new Uint8Array(size))
    let gone = false
    void connection.close(false).then(() => { gone = true })
    await vi.advanceTimersByTimeAsync(STALL_MS * 2)
    expect(gone).toBe(false)
    await vi.advanceTimersByTimeAsync(8000 * 6 + STALL_MS)
    expect(gone).toBe(true)
    expect(taken()).toBe(size)
    expect(events).toEqual(['end', 'closed'])
  })

  /** A peer that says `question` before the program closes, and `later` after it. */
  const heard = async (question: number, read: number, later: number): Promise<{ events: string[], taken: () => number }> => {
    let say!: (bytes: number) => void
    const { handle, taken, events } = slow(1)
    Object.assign(handle, {
      reset: async () => { events.push('reset') },
      readable: new ReadableStream<Uint8Array>({ start: (controller) => { say = (bytes) => { controller.enqueue(new Uint8Array(bytes)) } } })
    })
    const connection = open(handle)
    if (question > 0) say(question)
    await vi.advanceTimersByTimeAsync(1)
    connection.take(read, false)
    connection.write(new Uint8Array(100))
    let gone = false
    void connection.close(false).then(() => { gone = true })
    if (later > 0) say(later)
    await vi.advanceTimersByTimeAsync(400)
    expect(gone).toBe(true)
    return { events, taken }
  }

  it('is closed at once behind what was written, though its peer ends nothing', async () => {
    const { events, taken } = await heard(8, 8, 0)
    expect([taken(), ...events]).toEqual([100, 'end', 'closed'])
  })

  it('resets a peer that sends more after it, and one whose words were never read, behind what was written', async () => {
    const more = await heard(8, 8, 5)
    expect([more.taken(), ...more.events]).toEqual([100, 'end', 'reset', 'closed'])
    // No end before the reset: the peer is not told that all it said was read.
    const unread = await heard(8, 3, 0)
    expect([unread.taken(), ...unread.events]).toEqual([100, 'reset', 'closed'])
  })

  // A write in flight holds the abort back, so the handle is left open until the reset is in, or one more grace.
  it('gives up on a peer that takes nothing for the whole grace, and never with a clean end', async () => {
    const { handle, events } = slow(60_000)
    const connection = open(handle)
    connection.write(new Uint8Array(10))
    let gone = false
    void connection.close(false).then(() => { gone = true })
    await vi.advanceTimersByTimeAsync(STALL_MS - 100)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(2000)
    expect(gone).toBe(true)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect(events).toEqual(['closed'])
  })

  it('resets a socket whose peer takes nothing through the handle, and gives it back at once', async () => {
    const { handle, events } = slow(undefined)
    Object.assign(handle, { reset: async () => { events.push('reset') } })
    const connection = open(handle)
    connection.write(new Uint8Array(10))
    void connection.close(false)
    await vi.advanceTimersByTimeAsync(STALL_MS + 100)
    expect(events).toEqual(['reset', 'closed'])
  })

  it('waits for a writer that was already closing, not for the refusal of a second close', async () => {
    const { handle, taken } = slow(1000)
    const writer = handle.writable.getWriter()
    void writer.write(new Uint8Array(3))
    void writer.close()
    let gone = false
    void releaseBehindWrites({ writer, release: () => {}, graceMs: STALL_MS }).then(() => { gone = true })
    await vi.advanceTimersByTimeAsync(500)
    expect(gone).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(gone).toBe(true)
    expect(taken()).toBe(3)
  })
})

describe('names and strings', () => {
  it('two names on one address are both remembered, the one resolved last first', () => {
    const names = new ResolvedNames()
    const address = parseAddress('192.0.2.7') as NonNullable<ReturnType<typeof parseAddress>>
    names.remember('a.example', address)
    names.remember('b.example', address)
    expect(names.namesFor(address)).toEqual(['b.example', 'a.example'])
    names.remember('a.example', address)
    expect(names.namesFor(address)).toEqual(['a.example', 'b.example'])
  })

  it('port_bridge refuses a name longer than a path before reading it', async () => {
    const read: number[] = []
    const call = { memory: { string: (_: number, length: number) => { read.push(length); return '' } } } as unknown as Call
    const bridge = systemCalls.port_bridge as (call: Call, ...args: number[]) => number
    expect(() => bridge(call, 0, 100_000, 0, 1, 1)).toThrow(expect.objectContaining({ errno: E.NAMETOOLONG }))
    expect(read).toEqual([])
  })
})
