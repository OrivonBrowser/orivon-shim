// The calls by which a C library says what of a file it keeps in the program's own memory (kernel/shared/followed.ts), made
// by one that says what is not so: it may spoil the files the program itself writes, and neither another nor what the family may hold.

import { afterEach, describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { linuxShared } from '../kernel/calls/linux-shared.js'
import { E } from '../kernel/errno.js'
import { LIMITS } from '../kernel/limits.js'
import { takeSeen } from '../kernel/shared/copies-of.js'
import type { Kernel, Process } from '../kernel/types.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { settle, store } from './support/shared-world.js'

const PAGE = 65536
const READ = 1
const WRITE = 3
const ends: Array<() => void> = []
afterEach(async () => { for (const end of ends.splice(0)) end(); await settle() })

function program (...files: RegularFile[]) {
  const kernel = { options: {}, whenStopped: (_: Process, work: () => void) => { work() } } as unknown as Kernel
  const memory = new GuestMemory()
  const rawMemory = new WebAssembly.Memory({ initial: 16 })
  memory.bind(rawMemory)
  const process = { pid: 1, status: undefined, rawMemory, cleanups: new Set<() => void>() } as unknown as Process
  ends.push(() => { for (const cleanup of process.cleanups) cleanup() })
  const call = { kernel, process, memory, thread: { ended: false }, fds: { need: (fd: number) => ({ file: files[fd] }) } }
  const run = (number: number) => async (...args: number[]): Promise<number> =>
    await (linuxShared as unknown as Record<number, (...all: unknown[]) => Promise<number>>)[number]!(call, ...Array.from({ length: 6 }, (_, at) => BigInt(args[at] ?? 0)))
  return { kernel, map: run(10025), move: run(10026), msync: run(10028), put: (at: number, text: string) => { memory.bytes(at, text.length).set(new TextEncoder().encode(text)) } }
}

/** A file of one page that starts with `text`, and may be written unless it says not. */
async function file (text: string, writable = true) {
  const disk = store(text.padEnd(PAGE, '.'))
  // orivon:locked-global -- an open file of this test's own
  if (!writable) Object.defineProperty(disk.file, 'writable', { value: false })
  return disk
}

describe('a library that lies of what it mapped', () => {
  it('puts what is stored in a mapping of one file in no other, though it names the other\'s descriptor for it', async () => {
    const [one, other] = [await file('one', false), await file('other')]
    const { map, msync, put } = program(one.file, other.file)
    expect(await map(PAGE, PAGE, 0, 0, READ)).toBe(0)
    expect(await map(PAGE, PAGE, 1, 0, WRITE, 1)).toBe(-E.ACCES)
    put(PAGE, 'stored')
    await msync(PAGE, PAGE)
    expect([one.text(6), other.text(6)]).toEqual(['one...', 'other.'])
  })

  it('is told that a mapping does not grow to less, and the family holds no more for it', async () => {
    const disk = await file('one')
    const { kernel, map, move } = program(disk.file)
    expect(await map(PAGE, PAGE, 0, 0, WRITE)).toBe(0)
    for (const length of [0, 1, PAGE]) expect(await move(PAGE, PAGE, PAGE, length, -1)).toBe(-E.INVAL)
    expect(await move(PAGE, PAGE, 2 * PAGE, 0, -1)).toBe(-E.INVAL)
    expect(takeSeen(kernel, LIMITS.sharedMemoryBytes - PAGE + 1)).toBeUndefined()
    expect(await move(PAGE, PAGE, PAGE, 2 * PAGE, -1)).toBe(0)
  })
})
