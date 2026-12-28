// poll_oneoff waiting on standard input beside a time, the processor-time clocks, and the rights a program gives up.

import { afterEach, describe, expect, it } from 'vitest'
import { Errno } from '../errno.js'
import { createHostHarness, type HostHarness } from './support/host-harness.js'

const ROOT_FD = 3
const PATH = 0
const OUT = 512
const BUF = 1024
const IOV = 768
const EVENTS = 2048
const SUBS = 4096
const COUNT = 640
const READ = 1n << 1n
const WRITE = 1n << 6n

let h: HostHarness

afterEach(async () => { await h.cleanup() })

/** A source that hands over what `push` gives it, and ends at `end`. */
function pipe (): { read (max: number): Promise<Uint8Array>, push (text: string): void } {
  const queued: Uint8Array[] = []
  let wake: (() => void) | undefined
  return {
    push: (text) => { queued.push(new TextEncoder().encode(text)); wake?.() },
    read: async (max) => {
      while (queued.length === 0) await new Promise<void>((resolve) => { wake = resolve })
      const next = queued.shift() as Uint8Array
      if (next.length > max) queued.unshift(next.subarray(max))
      return next.subarray(0, max)
    }
  }
}

function subscriptions (timeoutMs: number): void {
  const view = new DataView(h.memory.buffer)
  view.setUint8(SUBS + 8, 0)
  view.setUint32(SUBS + 16, 1, true)
  view.setBigUint64(SUBS + 24, BigInt(timeoutMs) * 1_000_000n, true)
  view.setUint8(SUBS + 48 + 8, 1)
  view.setUint32(SUBS + 48 + 16, 0, true)
}

async function poll (timeoutMs: number): Promise<{ count: number, type: number, nbytes: bigint, flags: number }> {
  subscriptions(timeoutMs)
  expect(await h.call('poll_oneoff', SUBS, EVENTS, 2, COUNT)).toBe(Errno.SUCCESS)
  const view = new DataView(h.memory.buffer)
  return { count: h.u32(COUNT), type: view.getUint8(EVENTS + 10), nbytes: h.u64(EVENTS + 16), flags: view.getUint16(EVENTS + 24, true) }
}

describe('poll_oneoff on standard input', () => {
  it('waits out the time when nothing arrives, and takes no bytes from the next read', async () => {
    const stdin = pipe()
    h = await createHostHarness({ stdin })
    const started = performance.now()
    expect(await poll(40)).toMatchObject({ count: 1, type: 0 })
    expect(performance.now() - started).toBeGreaterThanOrEqual(30)
    stdin.push('hello')
    expect(await poll(5_000)).toMatchObject({ count: 1, type: 1, nbytes: 5n, flags: 0 })
    h.iovec(IOV, BUF, 2)
    expect(await h.call('fd_read', 0, IOV, 1, OUT)).toBe(Errno.SUCCESS)
    expect(h.text(BUF, h.u32(OUT))).toBe('he')
    expect(await poll(5_000)).toMatchObject({ type: 1, nbytes: 3n })
    h.iovec(IOV, BUF, 64)
    await h.call('fd_read', 0, IOV, 1, OUT)
    expect(h.text(BUF, h.u32(OUT))).toBe('llo')
  })

  it('wakes as soon as input arrives, and says when it has ended', async () => {
    const stdin = pipe()
    h = await createHostHarness({ stdin })
    setTimeout(() => { stdin.push('') }, 20)
    expect(await poll(10_000)).toMatchObject({ count: 1, type: 1, nbytes: 0n, flags: 1 })
  })
})

describe('the processor-time clocks', () => {
  it('advance with work and not with waiting', async () => {
    h = await createHostHarness({ stdin: pipe() })
    const cpu = async (): Promise<bigint> => { await h.call('clock_time_get', 2, 0n, OUT); return h.u64(OUT) }
    const before = await cpu()
    await poll(120)
    const waited = await cpu() - before
    expect(waited).toBeLessThan(60_000_000n)
    const until = performance.now() + 100
    while (performance.now() < until) continue
    expect(await cpu() - before).toBeGreaterThan(90_000_000n)
    expect(await h.call('clock_res_get', 3, OUT)).toBe(Errno.SUCCESS)
    expect(h.u64(OUT)).toBe(1_000n)
  })
})

describe('rights a program gives up', () => {
  async function open (): Promise<number> {
    const length = h.put(PATH, 'f')
    expect(await h.call('path_open', ROOT_FD, 0, PATH, length, 1, READ | WRITE, 0n, 0, OUT)).toBe(Errno.SUCCESS)
    return h.u32(OUT)
  }

  it('can only be narrowed, and a call that needs one given up fails NOTCAPABLE', async () => {
    h = await createHostHarness()
    const fd = await open()
    await h.call('fd_fdstat_get', fd, OUT)
    const base = h.u64(OUT + 8)
    expect(await h.call('fd_fdstat_set_rights', fd, base & ~WRITE, 0n)).toBe(Errno.SUCCESS)
    h.iovec(IOV, BUF, h.put(BUF, 'q'))
    expect(await h.call('fd_write', fd, IOV, 1, OUT)).toBe(Errno.NOTCAPABLE)
    expect(await h.call('fd_fdstat_set_rights', fd, base, 0n)).toBe(Errno.NOTCAPABLE)
    expect(await h.call('fd_fdstat_set_rights', fd, 0n, 0n)).toBe(Errno.SUCCESS)
    expect(await h.call('fd_read', fd, IOV, 1, OUT)).toBe(Errno.NOTCAPABLE)
    expect(await h.call('fd_seek', fd, 0n, 0, OUT)).toBe(Errno.NOTCAPABLE)
    expect(await h.call('fd_filestat_get', fd, OUT)).toBe(Errno.NOTCAPABLE)
    expect(await h.call('fd_fdstat_set_flags', fd, 1)).toBe(Errno.NOTCAPABLE)
  })

  it('a directory passes on no more than it holds', async () => {
    h = await createHostHarness()
    expect(await h.call('fd_fdstat_set_rights', ROOT_FD, 1n << 13n | 1n << 10n, READ)).toBe(Errno.SUCCESS)
    const fd = await open()
    h.iovec(IOV, BUF, h.put(BUF, 'q'))
    expect(await h.call('fd_write', fd, IOV, 1, OUT)).toBe(Errno.NOTCAPABLE)
    const length = h.put(PATH, 'f')
    expect(await h.call('path_unlink_file', ROOT_FD, PATH, length)).toBe(Errno.NOTCAPABLE)
  })

  it('a directory that gave up the right to resize what is under it empties nothing by O_TRUNC', async () => {
    h = await createHostHarness()
    const fd = await open()
    h.iovec(IOV, BUF, h.put(BUF, 'kept'))
    expect(await h.call('fd_write', fd, IOV, 1, OUT)).toBe(Errno.SUCCESS)
    await h.call('fd_fdstat_get', ROOT_FD, OUT)
    const [base, inheriting] = [h.u64(OUT + 8), h.u64(OUT + 16)]
    const RESIZE = 1n << 19n
    expect(base & RESIZE).toBe(RESIZE)
    const truncate = async (): Promise<number> => await h.call('path_open', ROOT_FD, 0, PATH, h.put(PATH, 'f'), 8, READ, 0n, 0, OUT)
    const size = async (): Promise<bigint> => {
      await h.call('path_filestat_get', ROOT_FD, 0, PATH, h.put(PATH, 'f'), OUT)
      return h.u64(OUT + 32)
    }
    expect(await h.call('fd_fdstat_set_rights', ROOT_FD, base & ~RESIZE, inheriting)).toBe(Errno.SUCCESS)
    expect(await truncate()).toBe(Errno.NOTCAPABLE)
    expect(await size()).toBe(4n)
    expect(await h.call('path_open', ROOT_FD, 0, PATH, h.put(PATH, 'f'), 0, READ, 0n, 0, OUT)).toBe(Errno.SUCCESS)
  })

  it('a directory that still holds that right empties a file by O_TRUNC after other rights are given up', async () => {
    h = await createHostHarness()
    await h.call('fd_fdstat_get', await open(), OUT)
    await h.call('fd_fdstat_get', ROOT_FD, OUT)
    const [base, inheriting] = [h.u64(OUT + 8), h.u64(OUT + 16)]
    expect(await h.call('fd_fdstat_set_rights', ROOT_FD, base & ~(1n << 26n), inheriting)).toBe(Errno.SUCCESS)
    expect(await h.call('path_open', ROOT_FD, 0, PATH, h.put(PATH, 'f'), 8, READ | WRITE, 0n, 0, OUT)).toBe(Errno.SUCCESS)
  })

  it('a flag set on standard input or output, or on a directory, is taken and changes nothing', async () => {
    h = await createHostHarness()
    for (const fd of [0, 1, ROOT_FD]) {
      expect(await h.call('fd_fdstat_set_flags', fd, 16 | 4)).toBe(Errno.SUCCESS)
      await h.call('fd_fdstat_get', fd, OUT)
      expect(new DataView(h.memory.buffer).getUint16(OUT + 2, true)).toBe(0)
    }
  })
})
