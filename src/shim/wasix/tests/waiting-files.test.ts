// The kernel's own open files, driven as the calls drive them: what a pipe, a socket pair, an event counter and an epoll
// do at their edges.

import { describe, expect, it } from 'vitest'
import { waitFor } from '../kernel/call.js'
import { E } from '../kernel/errno.js'
import type { Call } from '../kernel/types.js'
import { CAPACITY } from '../kernel/waiting/conduit.js'
import { EPOLL, Epoll } from '../kernel/waiting/epoll.js'
import { EventCounter } from '../kernel/waiting/event-counter.js'
import { createPipe } from '../kernel/waiting/pipe.js'
import { createSocketPair } from '../kernel/sockets/unix.js'

function fakeCall (signals: number[] = []): Call {
  const thread = { ended: false, channel: { hasFlag: () => false }, waits: new Set<(reason: Error) => void>() }
  return {
    kernel: { sendSignal: (_: unknown, signal: number) => { signals.push(signal) } },
    process: {},
    thread,
    wait: (sources: Iterable<never>, check: () => never, options?: object) => waitFor(thread, sources, check, options)
  } as unknown as Call
}

const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(7)
const number = (value: bigint): Uint8Array => new Uint8Array(new BigUint64Array([value]).buffer)
const errno = async (promise: Promise<unknown>): Promise<number> => await promise.then(() => 0, (error: { errno: number }) => error.errno)
const data = { ptr: 0, fd: 3, data1: 0, data2: 0n }
const events = (epoll: Epoll): number[] => epoll.take(8).map((report) => report.events)

describe('a pipe', () => {
  it('holds 64 KiB and takes a small write whole or not at all', async () => {
    const [reading, writing] = createPipe()
    writing.flags = 4
    const call = fakeCall()
    expect(await writing.write(call, bytes(CAPACITY - 100))).toBe(CAPACITY - 100)
    expect(await errno(writing.write(call, bytes(4096)))).toBe(E.AGAIN)
    expect(await writing.write(call, bytes(5000))).toBe(100)
    expect(writing.readiness().writable).toBe(false)
    await reading.read(call, 5000)
    expect(writing.readiness().writable).toBe(true)
  })

  it('finishes a large blocking write as a reader makes room', async () => {
    const [reading, writing] = createPipe()
    const call = fakeCall()
    const written = writing.write(call, bytes(CAPACITY * 2 + 5))
    let got = 0
    while (got < CAPACITY * 2 + 5) got += (await reading.read(call, 9000)).length
    expect(await written).toBe(CAPACITY * 2 + 5)
  })

  it('ends its reader when the writer closes, and fails a writer with PIPE and SIGPIPE when the reader closes', async () => {
    const signals: number[] = []
    const call = fakeCall(signals)
    const [reading, writing] = createPipe()
    const waiting = reading.read(call, 8)
    await writing.release()
    expect((await waiting).length).toBe(0)

    const [gone, orphan] = createPipe()
    await gone.release()
    expect(await errno(orphan.write(call, bytes(1)))).toBe(E.PIPE)
    expect(signals).toEqual([13])
  })
})

describe('a socket pair', () => {
  it('joins the bytes of a stream and keeps the bounds of datagrams', async () => {
    const call = fakeCall()
    const [a, b] = createSocketPair(false)
    await a.write(call, bytes(2))
    await a.write(call, bytes(3))
    expect((await b.read(call, 64)).length).toBe(5)

    const [c, d] = createSocketPair(true)
    await c.write(call, bytes(6))
    await c.write(call, bytes(0))
    const cut = await d.receive(call, 4, {})
    expect([cut.data.length, cut.truncated]).toEqual([4, true])
    expect(d.readiness().readable).toBe(true)
    expect((await d.read(call, 4)).length).toBe(0)
    d.flags = 4
    expect(await errno(d.read(call, 4))).toBe(E.AGAIN)
  })

  it('tells a half close as the end of input without a hang-up', async () => {
    const call = fakeCall()
    const [a, b] = createSocketPair(false)
    a.shutdown(false, true)
    expect(b.readiness()).toMatchObject({ readable: true, readClosed: true, hangup: false })
    expect((await b.read(call, 8)).length).toBe(0)
    expect(await b.write(call, bytes(1))).toBe(1)
    a.release()
    expect(b.readiness().hangup).toBe(true)
  })
})

describe('an event counter', () => {
  it('counts, takes one at a time as a semaphore, and refuses what Linux refuses', async () => {
    const call = fakeCall()
    const counter = new EventCounter(2n, 1 | 4)
    expect((await counter.read(call, 8))[0]).toBe(1)
    expect((await counter.read(call, 8))[0]).toBe(1)
    expect(await errno(counter.read(call, 8))).toBe(E.AGAIN)
    expect(await errno(counter.read(call, 4))).toBe(E.INVAL)
    expect(await errno(counter.write(call, number(0xffffffffffffffffn)))).toBe(E.INVAL)
    await counter.write(call, number(0xfffffffffffffffen))
    expect(await errno(counter.write(call, number(1n)))).toBe(E.AGAIN)
  })
})

describe('an epoll', () => {
  it('reports level-triggered input until it is read, and edge-triggered input once for each arrival', async () => {
    const call = fakeCall()
    const [reading, writing] = createPipe()
    const epoll = new Epoll()
    epoll.add(3, reading, EPOLL.IN, data, () => true)
    expect(events(epoll)).toEqual([])
    await writing.write(call, bytes(1))
    expect(events(epoll)).toEqual([EPOLL.IN])
    expect(events(epoll)).toEqual([EPOLL.IN])
    epoll.modify(3, reading, EPOLL.IN | EPOLL.ET, data)
    expect(events(epoll)).toEqual([EPOLL.IN])
    expect(events(epoll)).toEqual([])
    await writing.write(call, bytes(1))
    expect(events(epoll)).toEqual([EPOLL.IN])
  })

  it('stays quiet after a one-shot report until it is changed', async () => {
    const counter = new EventCounter(1n, 0)
    const epoll = new Epoll()
    epoll.add(3, counter, EPOLL.IN | EPOLL.ONESHOT, data, () => true)
    expect(events(epoll)).toEqual([EPOLL.IN])
    expect(events(epoll)).toEqual([])
    epoll.modify(3, counter, EPOLL.IN | EPOLL.ONESHOT, data)
    expect(events(epoll)).toEqual([EPOLL.IN])
  })

  it('reports a hang-up and an error unasked', () => {
    const [reading, writing] = createPipe()
    const [gone, orphan] = createPipe()
    const epoll = new Epoll()
    epoll.add(3, reading, 0, data, () => true)
    epoll.add(5, orphan, EPOLL.OUT, data, () => true)
    void writing.release()
    void gone.release()
    // The second had room to write when it was added, and so was ready first.
    expect(events(epoll)).toEqual([EPOLL.OUT | EPOLL.ERR, EPOLL.HUP])
  })

  it('tells the descriptor of one file that was added last first of what arrives, and in the order they were added of what was there', async () => {
    const call = fakeCall()
    const [reading, writing] = createPipe()
    const told = (epoll: Epoll, max = 8): number[] => epoll.take(max).map((report) => report.data.fd)
    const watching = (): Epoll => {
      const epoll = new Epoll()
      for (const fd of [3, 4, 5]) epoll.add(fd, reading, EPOLL.IN, { ...data, fd }, () => true)
      return epoll
    }
    const epoll = watching()
    await writing.write(call, bytes(1))
    expect([told(epoll), told(epoll), told(epoll, 1), told(epoll)]).toEqual([[5, 4, 3], [5, 4, 3], [5], [4, 3, 5]])
    await reading.read(call, 1)
    expect(told(epoll)).toEqual([])
    await writing.write(call, bytes(1))
    expect(told(epoll)).toEqual([5, 4, 3])
    expect(told(watching())).toEqual([3, 4, 5])
  })

  it('takes the ready files in turn when there are more than the caller has room for', () => {
    const epoll = new Epoll()
    for (let fd = 3; fd < 7; fd++) epoll.add(fd, new EventCounter(1n, 0), EPOLL.IN, { ...data, fd }, () => true)
    const seen = [...epoll.take(2), ...epoll.take(2)].map((report) => report.data.fd)
    expect(seen.sort()).toEqual([3, 4, 5, 6])
  })

  it('forgets a file nobody holds, and refuses a file, itself and a loop', () => {
    const inner = new Epoll()
    const outer = new Epoll()
    let open = true
    inner.add(3, new EventCounter(1n, 0), EPOLL.IN, data, () => open)
    outer.add(4, inner, EPOLL.IN, data, () => true)
    expect(events(outer)).toEqual([EPOLL.IN])
    open = false
    expect(events(outer)).toEqual([])
    expect(() => inner.add(5, outer, EPOLL.IN, data, () => true)).toThrow(expect.objectContaining({ errno: E.LOOP }))
    expect(() => inner.add(6, inner, EPOLL.IN, data, () => true)).toThrow(expect.objectContaining({ errno: E.INVAL }))
    expect(() => inner.add(7, { kind: 'file' } as never, EPOLL.IN, data, () => true)).toThrow(expect.objectContaining({ errno: E.PERM }))
  })
})
