// A program whose C library keeps the files it maps in the program's own memory and tells the kernel of them (kernel/shared/followed.ts),
// for tests that make those calls themselves.

import { GuestMemory } from '../../../wasi/memory.js'
import { linuxShared } from '../../kernel/calls/linux-shared.js'
import type { Kernel, Process } from '../../kernel/types.js'
import type { RegularFile } from '../../kernel/vfs/file.js'
import { settle } from './shared-world.js'

const ends: Array<() => void> = []

/** After each test. */
export async function endPrograms (): Promise<void> {
  for (const end of ends.splice(0)) end()
  await settle()
}

export function program (...files: RegularFile[]) {
  const kernel = { options: {}, whenStopped: (_: Process, work: () => void) => { work() } } as unknown as Kernel
  const memory = new GuestMemory()
  const rawMemory = new WebAssembly.Memory({ initial: 16 })
  memory.bind(rawMemory)
  const process = { pid: 1, status: undefined, rawMemory, cleanups: new Set<() => void>() } as unknown as Process
  ends.push(() => { for (const cleanup of process.cleanups) cleanup() })
  const call = { kernel, process, memory, thread: { ended: false }, fds: { need: (fd: number) => ({ file: files[fd] }) } }
  const run = (number: number) => async (...args: number[]): Promise<number> =>
    await (linuxShared as unknown as Record<number, (...all: unknown[]) => Promise<number>>)[number]!(call, ...Array.from({ length: 6 }, (_, at) => BigInt(args[at] ?? 0)))
  return {
    kernel,
    map: run(10025),
    move: run(10026),
    msync: run(10028),
    put: (at: number, text: string) => { memory.bytes(at, text.length).set(new TextEncoder().encode(text)) },
    seen: (at: number, length: number) => new TextDecoder().decode(memory.bytes(at, length).slice())
  }
}
