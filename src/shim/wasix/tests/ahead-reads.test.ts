// What there is to read of the connections an epoll names, handed to the thread with the answer and read without a call (shared-reads.ts): the same bytes,
// ends, errors and events as Linux gives, whatever happens to a connection between the two.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Descriptors } from '../kernel/descriptors.js'
import { E } from '../kernel/errno.js'
import { loopbackAddress } from '../kernel/sockets/address.js'
import { familyNet } from '../kernel/sockets/family.js'
import { LinkEnd } from '../kernel/sockets/link.js'
import { SOL_SOCKET } from '../kernel/sockets/linux-numbers.js'
import { Option, SocketOptions } from '../kernel/sockets/options.js'
import { setOption, SO } from '../kernel/sockets/sockopt.js'
import { NONBLOCK } from '../kernel/sockets/socket.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { type Ahead, aheadIn, aheadMessage, LOOK, SharedReads } from '../shared-reads.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { errnoOf, testCall, type TestCall } from './support/kernel-call.js'
import { runProgram } from './support/run-program.js'

describe('an offer of input', () => {
  /** The kernel's side and a thread's, over one file with input at descriptor 5. */
  const two = (): { kernel: SharedReads, thread: SharedReads, id: number } => {
    const kernel = new SharedReads(undefined, true)
    const id = kernel.openPlace() as number
    kernel.putPlace(5, id)
    kernel.tell(id, LOOK.ASK, 100)
    return { kernel, thread: new SharedReads(kernel.buffer, false, kernel.writes), id }
  }

  it('is taken once, whole or in part, and the kernel hears once how much', () => {
    for (const [length, all, look] of [[8, true, LOOK.QUIET], [3, false, LOOK.ASK]] as const) {
      const { kernel, thread, id } = two()
      const read = vi.fn()
      kernel.onRead = read
      const offer = kernel.offer(id)
      expect(thread.takeAhead(5, offer, length, all)).toBe(true)
      expect(thread.takeAhead(5, offer, 1, false)).toBe(false)
      expect(thread.finds(5, look)).toBe(true)
      expect([kernel.taken(id, false), kernel.taken(id, true)]).toEqual([length, 0])
      expect(read.mock.calls).toEqual([[length]])
    }
  })

  it('ends with whatever happens to the file, a write under way, a read by the kernel and a newer offer', () => {
    const ways: ReadonlyArray<(kernel: SharedReads, id: number) => void> = [
      (kernel, id) => { kernel.tell(id, LOOK.ASK, 100) },
      (kernel) => { kernel.writes.posted() },
      (kernel, id) => { expect(kernel.taken(id, true)).toBe(0) },
      (kernel, id) => { kernel.offer(id) },
      (kernel) => { kernel.putPlace(5, undefined) },
      (kernel, id) => { kernel.closePlace(id); kernel.putPlace(5, kernel.openPlace()) }
    ]
    for (const [n, way] of ways.entries()) {
      const { kernel, thread, id } = two()
      const offer = kernel.offer(id)
      way(kernel, id)
      expect(thread.takeAhead(5, offer, 1, true), String(n)).toBe(false)
    }
  })

  it('leaves what the kernel told of meanwhile', () => {
    const { kernel, thread, id } = two()
    const offer = kernel.offer(id)
    expect(thread.takeAhead(5, offer, 8, true)).toBe(true)
    kernel.tell(id, LOOK.ASK, 100)
    expect(thread.finds(5, LOOK.QUIET)).toBe(false)
  })

  it('crosses with its bytes, of any length', () => {
    const ahead: Ahead[] = [1, 4, 0, 7, 4096].map((length, n) => ({ id: n + 1, number: n * 9 + 1, look: n << 3, data: new Uint8Array(length).fill(n + 1) }))
    expect([...aheadIn(aheadMessage(ahead)).values()]).toEqual(ahead)
  })
})

describe('a connection whose input a thread takes by itself', () => {
  const data = (from: number, length: number): Uint8Array => Uint8Array.from({ length }, (_, n) => from + n)
  /** One end of a connection at descriptor 5 of a program, and the other; `take` is its thread, which takes `length` bytes of the last `offer`. */
  const connected = (): { call: TestCall, peer: TcpSocket, own: TcpSocket, fds: Descriptors, offer: () => number[] | undefined, take: (length: number) => boolean, read: (max: number) => Promise<number[]>, posts: () => boolean } => {
    const call = testCall()
    const net = familyNet(call.kernel)
    const at = (port: number): { address: ReturnType<typeof loopbackAddress>, port: number } => ({ address: loopbackAddress(4), port })
    const ends = LinkEnd.pair(at(1000), at(80))
    const [peer, own] = ends.map((end, n) => TcpSocket.connected(net, 4, new SocketOptions(), end, at(n === 0 ? 1000 : 80), at(n === 0 ? 80 : 1000))) as [TcpSocket, TcpSocket]
    const fds = new Descriptors()
    fds.tellIn(new SharedReads(undefined, true))
    fds.add(own, { minimum: 5 })
    const { reads } = fds
    if (reads === undefined) throw new Error('no block')
    const thread = new SharedReads(reads.buffer, false, reads.writes)
    let last: Ahead | undefined
    return {
      call, peer, own, fds,
      offer: () => { last = own.ahead(reads, 16_384); return last === undefined ? undefined : [...last.data] },
      take: (length) => last !== undefined && thread.takeAhead(5, last, length, length === last.data.length),
      read: async (max) => [...await own.read(call, max)],
      posts: () => thread.takes(5, 1, () => 1) !== 0
    }
  }

  it('gives a read that waited for more and ran out of time only what is left', async () => {
    const { call, peer, own, offer, take, read } = connected()
    own.options.times.set(Option.RECV_TIMEOUT, 50_000_000n)
    const waits = own.recv(call, 100, { waitAll: true })
    await peer.write(call, data(1, 10))
    expect(offer()).toEqual([...data(1, 10)])
    expect(take(4)).toBe(true)
    expect([...(await waits).data]).toEqual([...data(5, 6)])
    await peer.write(call, data(20, 3))
    expect(await read(100)).toEqual([...data(20, 3)])
  })

  it('comes once where a thread takes it at any moment of a read by the kernel, and is offered again without what was taken', async () => {
    for (let moment = 0; moment < 8; moment++) {
      const { call, peer, own, offer, take, read } = connected()
      own.flags = NONBLOCK
      await peer.write(call, data(1, 10))
      offer()
      const reads = read(100).catch(() => [])
      for (let n = 0; n < moment; n++) await Promise.resolve()
      const taken = take(10) ? 10 : 0
      expect((await reads).length + taken, `moment ${String(moment)}`).toBe(10)
    }
    const { call, peer, own, offer, take } = connected()
    await peer.write(call, data(1, 10))
    offer()
    // Taken after the epoll looked at the connection, and before it offers the input to another thread.
    own.readiness()
    expect(take(4)).toBe(true)
    expect(offer()).toEqual([...data(5, 6)])
  })

  it('is asked of the kernel once the least a read waits for is another', async () => {
    const { call, peer, own, offer, take } = connected()
    await peer.write(call, data(1, 10))
    expect(offer()).toHaveLength(10)
    const value = call.place(4)
    call.memory.u32(value, 100)
    await setOption(call, own, SOL_SOCKET, SO.RCVLOWAT, value, 4)
    expect(take(10)).toBe(false)
    expect(own.readiness()).toMatchObject({ readable: false, available: 10 })
    expect(offer()).toBeUndefined()
    await peer.write(call, new Uint8Array(90))
    expect(own.readiness().readable).toBe(true)
  })

  it('keeps for the others what a thread of a program that is over was about to take', async () => {
    const { call, peer, fds, own, offer, take, read } = connected()
    const other = new Descriptors()
    other.add(own)
    await peer.write(call, data(1, 10))
    offer()
    // The thread has looked at its descriptor, and its program ends before it goes on.
    const word = new Int32Array((fds.reads as SharedReads).buffer)
    const before = word.slice()
    await fds.closeAll()
    const now = word.findIndex((value, n) => n < 1024 && value !== before[n])
    Atomics.store(word, now, before[now] as number)
    const { reads } = fds
    expect(new SharedReads((reads as SharedReads).buffer, false, reads?.writes).placeOf(5)).not.toBe(0)
    expect(take(10)).toBe(false)
    expect(own.readiness().available).toBe(10)
    expect(await read(100)).toEqual([...data(1, 10)])
  })

  it('is written to by the kernel once the peer has ended: the write may reset it, which the next is told of', async () => {
    const { call, peer, own, posts } = connected()
    expect(posts()).toBe(true)
    peer.shutdown(true, true)
    expect(posts()).toBe(false)
    expect(await own.write(call, data(1, 5))).toBe(5)
    expect(await errnoOf(async () => await own.write(call, data(1, 5)))).toBe(E.PIPE)
    expect(await errnoOf(async () => await peer.read(call, 5))).toBe(E.CONNRESET)
  })

  it('is shut again without an error while what was written has not all gone, as on Linux', async () => {
    const { call, peer, own, read } = connected()
    peer.flags = own.flags = NONBLOCK
    let all = 0
    for (let n = 1; n > 0;) { n = await peer.write(call, new Uint8Array(100_000)).catch(() => 0); all += n }
    peer.shutdown(false, true)
    own.shutdown(false, true)
    expect(await errnoOf(() => { peer.shutdown(true, true) })).toBe(0)
    for (let n = 1; n > 0;) { n = (await read(100_000)).length; all -= n }
    expect(all).toBe(0)
    for (const end of [peer, own]) expect(await errnoOf(() => { end.shutdown(true, true) })).toBe(E.NOTCONN)
  })
})

describe('a program that reads, writes, ends and resets connections between its own processes', () => {
  let guestSource = ''
  beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

  /** SHA-256 of `log.0` and `log.1` one after the other, by seed, as the same source built by Linux's own compiler writes them (`STREAMS_MODEL=<that program>` compares with it anew). */
  const LINUX: Readonly<Record<string, string>> = {
    1: '30798bfadbbb5e3d45db2727a77086573ce101467c8a12046b2e6f2afd53013f',
    3: 'c2c0c74f374122311a9b5529a73bf69723ccfd91e5fe9b14860255065208cbcc',
    6: '5bd721126f15cc6f200ef2e72c71f78b84ff95b385b1f0a7bd571e3c482421e3',
    7: 'a5d61ab815c429d041f6622c56cbcde2b39eee431473b855db10d77cb32773c9',
    11: '0d3a7671f06af7421e70e2d378652dc558aa9103f0db8a127d3d3e60e0f07974',
    14: '8d0deab6583bb4c2f1a4ba24ba48d13487bd7fcd77cba0069517def7ff666ca5',
    175: '23e6a9d49ddf5e71910eb2c465fc08e065236cc51d406910f7affbca56c91184',
    204: 'dcfae6dc50eabfd45ffe3d40e8715ffa67c14c92d4c3a52a9e1e8832a9b02f80',
    279: 'b98ba82bf6f6155965718d3b8b58f6d90da90b5f6acb26ae15dc6c1b19deaa52'
  }
  const seeds = process.env['STREAMS_SEEDS']?.split(',') ?? Object.keys(LINUX)

  it.each(seeds)('is told what Linux tells it: seed %s', async (seed) => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-streams-model-'))
    const logs = (root: string): string => readFileSync(join(root, 'log.0'), 'latin1') + readFileSync(join(root, 'log.1'), 'latin1')
    const digest = (text: string): string => createHash('sha256').update(text, 'latin1').digest('hex')
    try {
      const native = process.env['STREAMS_MODEL']
      let linux: string | undefined
      if (native !== undefined) {
        const root = mkdtempSync(join(tmpdir(), 'orivon-streams-model-'))
        execFileSync(native, [seed, '150'], { cwd: root })
        linux = logs(root)
        rmSync(root, { recursive: true })
        console.log(`    ${seed}: '${digest(linux)}',`)
      }
      // That nobody outside reaches its servers, once for each.
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.resetModules()
      const { runProgram } = await import('./support/run-program.js')
      const counted = new Map<string, number>()
      const result = await runProgram(fixture('streams-model'), { guestSource, dir, net: false, counted: (name) => { counted.set(name, (counted.get(name) ?? 0) + 1) }, args: ['streams-model', seed, '150'] })
      expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' })
      // The first line that differs says more than two digests.
      if (linux !== undefined) { const theirs = linux.split('\n'); const own = logs(dir).split('\n'); const at = own.findIndex((line, n) => line !== theirs[n]); expect(at === -1 ? [] : own.slice(Math.max(0, at - 4), at + 4)).toEqual(at === -1 ? [] : theirs.slice(Math.max(0, at - 4), at + 4)) }
      expect(digest(logs(dir))).toBe(linux === undefined ? LINUX[seed] : digest(linux))
      // Else nothing here was read by a thread itself, and the run says nothing of it.
      expect(counted.get('fd_read, by the thread')).toBeGreaterThan(50)
    } finally {
      vi.restoreAllMocks()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

it('comes to one reader each, all of it and in order, where threads and programs read, write, grow, take signals and end at the same time', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const guestSource = await buildGuest(esbuild)
  let own = 0
  const counted = (name: string): void => { if (name === 'fd_read, by the thread') own++ }
  try {
    // An offer ends with the next write, so a slow or busy computer has its threads take fewer of them: from 350 a run to 50. The race is run until it was met often enough.
    for (let run = 0; run < 10 && own <= 100; run++) {
      const dir = mkdtempSync(join(tmpdir(), 'orivon-streams-race-'))
      try {
        const result = await runProgram(fixture('streams-race'), { guestSource, dir, net: false, counted, args: ['streams-race', '3000'] })
        expect(result).toMatchObject({ code: 0, stderr: '', stdout: 'each byte once: yes\nin order, waited for: yes\nin order, waited for: yes\nwhat is left is whole: yes\n' })
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
    expect(own).toBeGreaterThan(100)
  } finally { vi.restoreAllMocks() }
}, 120_000)
