// What the Linux calls must never lose: bytes a splice could not pass on, a file another program published first, what a
// program wrote while room was reserved, and a mapping that has to hear that its file was emptied.

import { isErrno } from '../kernel/vfs/errno.js'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { GuestMemory } from '../../wasi/memory.js'
import { Budget } from '../kernel/budget.js'
import { linuxFamily } from '../kernel/calls/linux.js'
import { waitFor, type Waiter } from '../kernel/call.js'
import { Descriptors } from '../kernel/descriptors.js'
import { E, fail } from '../kernel/errno.js'
import { createAttributes } from '../kernel/jobs/attributes.js'
import { createSocketPair } from '../kernel/sockets/unix.js'
import type { Call, Kernel, OpenFile, WaitOptions, Waitable } from '../kernel/types.js'
import { linkUnnamed, openUnnamed } from '../kernel/vfs/anonymous.js'
import { RegularFile } from '../kernel/vfs/file.js'
import { Freshness } from '../kernel/vfs/fresh.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { Nodes } from '../kernel/vfs/nodes.js'
import { openPath } from '../kernel/vfs/open.js'
import { createPipe } from '../kernel/waiting/pipe.js'

const SPLICE = 76
const FALLOCATE = 47
const NONBLOCK = 4

const syscall = linuxFamily()['syscall'] as unknown as (call: Call, number: number, ...args: bigint[]) => Promise<number>
let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

function callOf (fds = new Descriptors(), kernel: unknown = { options: {}, processes: new Map() }): Call {
  const raw = new WebAssembly.Memory({ initial: 4 })
  const memory = new GuestMemory()
  memory.bind(raw)
  const thread: Waiter = { ended: false, channel: { hasFlag: () => false }, waits: new Set() }
  const wait = async <T>(sources: Iterable<Waitable>, check: () => T | undefined, options?: WaitOptions): Promise<T | undefined> => await waitFor(thread, sources, check, options)
  return { kernel, process: { cwd: '/', env: [], attributes: createAttributes('/program', undefined, false) }, thread, memory, fds, wait } as unknown as Call
}

const bytes = (length: number, from = 0): Uint8Array => Uint8Array.from({ length }, (_, i) => (i + from) % 251)

/** What can be read from `file` without waiting. */
async function drain (call: Call, file: OpenFile): Promise<number[]> {
  const out: number[] = []
  while (file.readiness().available > 0) out.push(...await file.read(call, 1 << 20))
  return out
}

/** A writable open file that is no pipe, whose writes `write` answers. */
function sink (write: (data: Uint8Array) => number | Promise<number>): OpenFile {
  return {
    kind: 'socket', filetype: 6, flags: NONBLOCK, rights: { base: 64n, inheriting: 0n },
    readiness: () => ({ readable: false, writable: true, hangup: false, error: 0, available: 0, inputEdge: 0, outputEdge: 0 }),
    onChange: () => () => {}, read: async () => new Uint8Array(), write: async (_call: Call, data: Uint8Array) => await write(data),
    stat: async () => ({ ino: 0n, filetype: 6, size: 0n, mtimNs: 0n }), release: () => {}
  } as unknown as OpenFile
}

const splice = async (call: Call, from: OpenFile, to: OpenFile, length: number): Promise<number> =>
  await syscall(call, SPLICE, BigInt(call.fds.add(from)), 0n, BigInt(call.fds.add(to)), 0n, BigInt(length), 0n)

describe('splice keeps what the target did not take', () => {
  async function filledPipe (call: Call, data: Uint8Array): Promise<OpenFile> {
    const [reading, writing] = createPipe()
    await writing.write(call, data)
    return reading
  }

  it('leaves in the pipe what a target that is full refuses', async () => {
    const call = callOf()
    const reading = await filledPipe(call, bytes(5000))
    expect(await splice(call, reading, sink(() => { throw fail(E.AGAIN) }), 5000)).toBe(-E.AGAIN)
    expect(await drain(call, reading)).toEqual([...bytes(5000)])
  })

  it('leaves in the pipe what a target that takes a part has not taken', async () => {
    const call = callOf()
    const reading = await filledPipe(call, bytes(5000))
    expect(await splice(call, reading, sink(() => 1200), 5000)).toBe(1200)
    expect(await drain(call, reading)).toEqual([...bytes(3800, 1200)])
  })

  it('leaves in a pipe what another pipe had no room for', async () => {
    const call = callOf()
    const reading = await filledPipe(call, bytes(8000))
    const [out, into] = createPipe()
    await into.write(call, new Uint8Array(65_536 - 4096))
    into.flags = NONBLOCK
    expect(await splice(call, reading, into, 8000)).toBe(4096)
    expect(await drain(call, reading)).toEqual([...bytes(3904, 4096)])
    expect((await drain(call, out)).slice(-4096)).toEqual([...bytes(4096)])
  })

  it('leaves in a socket what a pipe had no room for', async () => {
    const call = callOf()
    const [near, far] = createSocketPair('stream', new Budget(Infinity), { pid: 1, uid: 1, gid: 1 })
    await far.write(call, bytes(8000))
    const [, into] = createPipe()
    await into.write(call, new Uint8Array(65_536 - 4096))
    into.flags = NONBLOCK
    expect(await splice(call, near, into, 8000)).toBe(4096)
    expect(await drain(call, near)).toEqual([...bytes(3904, 4096)])
  })

  it('passes each byte once where two splice from one pipe at a time', async () => {
    const call = callOf()
    const reading = await filledPipe(call, bytes(600))
    const got: number[] = []
    const slow = sink(async (data) => {
      await new Promise((resolve) => setImmediate(resolve))
      got.push(...data)
      return data.length
    })
    const [a, b] = [call.fds.add(reading), call.fds.add(slow)]
    const move = async (): Promise<number> => await syscall(call, SPLICE, BigInt(a), 0n, BigInt(b), 0n, 300n, 0n)
    expect(await Promise.all([move(), move()])).toEqual([300, 300])
    expect(got).toEqual([...bytes(600)])
  })
})

/** The site's files of a folder on this computer, and a kernel of them. */
async function family (): Promise<{ root: string, call: Call, vfs: ReturnType<typeof vfsFor> }> {
  disk = await createRealDiskFs()
  const kernel = { options: { fs: disk.orivon.fs }, processes: new Map() } as unknown as Kernel
  return { root: disk.root, call: callOf(new Descriptors(), kernel), vfs: vfsFor(kernel) }
}

describe('linkat of a file with no name', () => {
  it('gives the name to one of two that ask for it at once', async () => {
    const { root, call, vfs } = await family()
    const unnamed = await Promise.all(['first', 'second'].map(async (text) => {
      const file = await openUnnamed(vfs, call, '/', 0x42n, 0, false)
      await file.write(call, new TextEncoder().encode(text))
      return file
    }))
    const asked = await Promise.allSettled(unnamed.map(async (file) => { await linkUnnamed(vfs, call, file, '/', 'lock') }))
    expect(asked.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected'])
    const winner = asked.findIndex((one) => one.status === 'fulfilled')
    expect(isErrno((asked[1 - winner] as PromiseRejectedResult).reason, 'EEXIST')).toBe(true)
    expect(readFileSync(join(root, 'lock'), 'utf8')).toBe(['first', 'second'][winner])
    // The one that lost still has no name, and can be given another.
    await linkUnnamed(vfs, call, unnamed[1 - winner] as OpenFile, '/', 'other')
    expect(readdirSync(root).filter((name) => !name.startsWith('.')).sort()).toEqual(['lock', 'other'])
  })
})

describe('a shared mapping', () => {
  for (const [flags, rights] of [['w+', 0x42n], ['w', 0x40n]] as const) {
    it(`hears that its file was emptied by a '${flags}' open that may make it`, async () => {
      const { root, vfs } = await family()
      writeFileSync(join(root, 'state'), 'old bytes')
      const resized = vi.fn()
      vfs.nodes.of('state').mapped = { read: () => undefined, wrote: () => {}, resized, end: 0, ordered: async (task) => await task() }
      await openPath(vfs, undefined, { base: '/', path: 'state', follow: true, oflags: 1 | 8, rights, fdflags: 0 })
      expect(resized).toHaveBeenCalledWith(0)
    })
  }
})

describe('fallocate keeps what is written meanwhile', () => {
  /** A file of the site over a store that does `meanwhile` at the stat the room is measured by, and applies a write when `applying` says. */
  function fileOf (meanwhile: (file: RegularFile) => void, applying: (data: Uint8Array) => Promise<void> = async () => {}): { file: RegularFile, bytes: () => number[] } {
    let held = new Uint8Array([1, 2])
    let asked = 0
    const handle = {
      read: async ({ position, length }: { position: number, length: number }) => held.slice(position, position + length),
      write: async ({ position, data }: { position: number, data: Uint8Array }) => {
        const own = data.slice()
        await applying(own)
        const next = new Uint8Array(Math.max(held.length, position + own.length))
        next.set(held)
        next.set(own, position)
        held = next
        return own.length
      },
      stat: async () => {
        const stat = { size: held.length, isFile: true, isDirectory: false, mtimeMs: 0 }
        // The first is the look at the file's size before anything is done, the second the one the room is measured by.
        if (++asked === 2) meanwhile(file)
        return stat
      },
      truncate: async () => {},
      sync: async () => {},
      close: async () => {}
    }
    const file: RegularFile = new RegularFile(handle, new Nodes().of('f'), 0, 0xffn, new Freshness())
    return { file, bytes: () => [...held] }
  }

  const reserve = async (file: RegularFile, end: bigint): Promise<number> => {
    const call = callOf()
    return await syscall(call, FALLOCATE, BigInt(call.fds.add(file)), 0n, 0n, end, 0n, 0n)
  }

  it('a write that covers the last byte, made after the size was read', async () => {
    let written: Promise<number> | undefined
    const { file, bytes } = fileOf((self) => { written = self.writeAt(2, Uint8Array.of(3, 4, 5, 6)) })
    expect(await reserve(file, 6n)).toBe(0)
    await written
    expect(bytes()).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('a write the store has not yet applied', async () => {
    // The store applies the program's write first, and both after the size could be read.
    const { file, bytes } = fileOf(() => {}, async (data) => { await new Promise((resolve) => setTimeout(resolve, data.length > 1 ? 5 : 20)) })
    const written = file.writeAt(2, Uint8Array.of(3, 4, 5, 6))
    expect(await reserve(file, 6n)).toBe(0)
    await written
    expect(bytes()).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('a write made while the room is being written, which the store applies first', async () => {
    let written: Promise<number> | undefined
    let target: RegularFile | undefined
    const { file, bytes } = fileOf(() => {}, async (data) => {
      if (data.length !== 1) return
      written = target!.writeAt(2, Uint8Array.of(3, 4, 5, 6))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    target = file
    expect(await reserve(file, 6n)).toBe(0)
    await written
    expect(bytes()).toEqual([1, 2, 3, 4, 5, 6])
  })
})
