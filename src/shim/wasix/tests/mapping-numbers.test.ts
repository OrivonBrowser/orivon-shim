// The numbers 10025 and 10026 mean one thing to a library that has the host follow what it maps (../kernel/shared/followed.ts)
// and another to one that holds a memfd in its program's memory (../kernel/shared/own-memory.ts). Programs of both are
// published, so each call has to go where its library meant it.

import { afterEach, describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { linuxShared } from '../kernel/calls/linux-shared.js'
import type { Kernel, Process } from '../kernel/types.js'
import { MemoryFs, type MemoryFileNode } from '../kernel/vfs/memory.js'
import { settle } from './support/shared-world.js'

const PAGE = 65_536
const READ_WRITE = 3
/** O_RDWR as the sysroot has it. */
const RDWR = 0x14000000
const ends: Array<() => void> = []
afterEach(async () => { for (const end of ends.splice(0)) end(); await settle() })

/** A program whose descriptor 5 is the file. */
function program (kernel: Kernel, fs: MemoryFs, node: MemoryFileNode) {
  const memory = new GuestMemory()
  const rawMemory = new WebAssembly.Memory({ initial: 8 })
  memory.bind(rawMemory)
  const process = { pid: 1, status: undefined, rawMemory, cleanups: new Set<() => void>() } as unknown as Process
  ends.push(() => { for (const cleanup of process.cleanups) cleanup() })
  const file = fs.open(node, RDWR, 2n ** 64n - 1n)
  const call = { kernel, process, memory, thread: { ended: false }, fds: { need: (fd: number) => fd === 5 ? { file } : expect.fail(`descriptor ${String(fd)}`) } }
  const run = async (number: number, ...args: number[]): Promise<number> =>
    await (linuxShared as unknown as Record<number, (...all: unknown[]) => Promise<number>>)[number]!(call, ...Array.from({ length: 6 }, (_, at) => BigInt(args[at] ?? 0)))
  return { process, run, bytes: () => new Uint8Array(rawMemory.buffer) }
}

function world () {
  const kernel = { options: {}, whenStopped: (_: Process, work: () => void) => { work() } } as unknown as Kernel
  const fs = new MemoryFs()
  const node = fs.create('memfd')
  node.seals = 0
  fs.resize(node, 2 * PAGE)
  return { node, one: program(kernel, fs, node) }
}

describe('a number that two libraries use', () => {
  it('holds a memfd for the one that names a descriptor first, and lets go of it by a mode', async () => {
    const { node, one } = world()
    expect(await one.run(10025, 5, PAGE, PAGE, 0)).toBe(0)
    expect(node.own?.list).toMatchObject([{ address: PAGE, offset: 0, length: PAGE }])
    expect(one.process.followed).toBeUndefined()
    expect(await one.run(10026, PAGE, PAGE, 1)).toBe(0)
    expect(node.own?.list).toHaveLength(1)
    one.bytes()[PAGE] = 7
    expect(await one.run(10026, PAGE, PAGE, 2)).toBe(0)
    expect([node.own?.list, node.data[0]]).toEqual([[], 7])
  })

  it('follows a mapping for the one that names an address first, and moves it to another', async () => {
    const { node, one } = world()
    expect(await one.run(10025, PAGE, PAGE, 5, 0, READ_WRITE)).toBe(0)
    expect(node.own).toBeUndefined()
    expect(node.copies).toHaveLength(1)
    one.bytes()[PAGE] = 7
    expect(await one.run(10026, PAGE, PAGE, 2 * PAGE, 2 * PAGE, -1)).toBe(0)
    expect(one.bytes()[2 * PAGE]).toBe(7)
    one.bytes()[3 * PAGE] = 8
    expect(await one.run(10028, 2 * PAGE, 2 * PAGE)).toBe(0)
    expect([node.data[0], node.data[PAGE]]).toEqual([7, 8])
  })
})
