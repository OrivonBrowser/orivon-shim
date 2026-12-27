// A family's file of the site and one program that maps it, for tests that drive what happens to a mapping.

import { ARENA_IMPORT } from '../../arena/layout.js'
import { linuxShared } from '../../kernel/calls/linux-shared.js'
import { UNDECLARED } from '../../kernel/limits.js'
import { mappingsFor } from '../../kernel/shared/mappings.js'
import type { Kernel, Process, Program } from '../../kernel/types.js'
import { RegularFile, type OpenHandle } from '../../kernel/vfs/file.js'
import { Freshness } from '../../kernel/vfs/fresh.js'
import { Nodes } from '../../kernel/vfs/nodes.js'

export const PROT_READ = 1
export const PROT_WRITE = 2
const MAP_SHARED = 1

export const settle = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 40) }) }

/** A file of the site whose operations take a turn of the clock, and one of which can be made to wait. */
export function store (initial: string) {
  let bytes = new TextEncoder().encode(initial)
  const log: string[] = []
  const held = new Map<string, () => void>()
  const holding = new Map<string, () => void>()
  const pass = async (operation: string): Promise<void> => {
    const came = holding.get(operation)
    if (came === undefined) { await new Promise((resolve) => { setTimeout(resolve, 2) }); return }
    holding.delete(operation)
    await new Promise<void>((resolve) => { held.set(operation, resolve); came() })
  }
  const resize = (length: number): void => {
    const next = new Uint8Array(length)
    next.set(bytes.subarray(0, length))
    bytes = next
  }
  const handle = {
    read: async ({ position, length }: { position: number, length: number }) => {
      const data = bytes.slice(position, position + length)
      await pass('read')
      return data
    },
    write: async ({ position, data }: { position: number, data: Uint8Array }) => {
      const copy = data.slice()
      await pass('write')
      if (position + copy.length > bytes.length) resize(position + copy.length)
      bytes.set(copy, position)
      return copy.length
    },
    stat: async () => { await pass('stat'); return { size: bytes.length, isFile: true, isDirectory: false, mtimeMs: 0 } },
    truncate: async (length: number) => { await pass('truncate'); resize(length) },
    sync: async () => {},
    close: async () => { log.push('close') }
  } as unknown as OpenHandle
  const file = new RegularFile(handle, new Nodes().of('db'), 0, 2n | 64n, new Freshness())
  return {
    file,
    log,
    /** The next call of `operation` waits until it is let through. Resolves once that call has come. */
    hold: async (operation: string): Promise<void> => { await new Promise<void>((resolve) => { holding.set(operation, resolve) }) },
    release: (operation: string) => { held.get(operation)?.(); held.delete(operation) },
    text: (length = bytes.length) => new TextDecoder().decode(bytes.subarray(0, length)),
    size: () => bytes.length
  }
}

export const program = { info: { imports: [{ kind: 'memory', module: ARENA_IMPORT.module, name: ARENA_IMPORT.name }] } } as unknown as Program

export function world (file: RegularFile) {
  const kernel = { options: { wasm: WebAssembly }, resources: UNDECLARED, whenStopped: (_: Process, work: () => void) => { work() } } as unknown as Kernel
  const process = { pid: 1, program, status: undefined, cleanups: new Set<() => void>() } as unknown as Process
  const thread = { ended: false }
  const call = { kernel, process, thread, fds: { need: () => ({ file }) } }
  const mappings = mappingsFor(kernel)
  const run = async (number: number, ...args: number[]): Promise<number> =>
    await (linuxShared as unknown as Record<number, (...all: unknown[]) => number | Promise<number>>)[number]!(call, ...args.map(BigInt))
  return {
    mappings,
    process,
    thread,
    mmap: async (length: number, prot = PROT_READ | PROT_WRITE, offset = 0) => await run(10020, 3, length, offset, MAP_SHARED, prot),
    mremap: async (at: number, from: number, to: number) => await run(10023, at, from, to, 1),
    munmap: async (at: number, length: number) => await run(10021, at, length),
    msync: async (at: number, length: number) => await run(10022, at, length),
    put: (at: number, text: string) => { mappings.arena.bytes(at, text.length).set(new TextEncoder().encode(text)) },
    seen: (at: number, length: number) => new TextDecoder().decode(mappings.arena.bytes(at, length).slice()),
    /** What the end of the process does to its mappings. */
    exit: () => { for (const cleanup of process.cleanups) cleanup() }
  }
}
