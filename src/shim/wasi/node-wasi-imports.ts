// The `wasiImport` table of `new WASI`. Where the thread has synchronous files it holds plain functions a caller can pass
// to any instantiation; elsewhere the functions that may wait are JSPI suspending imports (instantiate.ts).

import type { WasiHost } from './host.js'
import { Errno, errnoFor } from './errno.js'
import { GuestMemory } from './memory.js'
import { WasiExit } from './termination.js'
import type { InputDescriptor } from './node-wasi-stdio.js'
import { fileCalls } from './node-wasi-files.js'
import { closeSync, fileOf } from '../fs/handle.js'
import { suspendingImports } from './instantiate.js'

type ImportFn = (...args: never[]) => number | Promise<number>

export interface Imports {
  readonly table: Record<string, unknown>
  /** The memory every function reads and writes, bound once by start(), initialize() or finalizeBindings(). */
  bind (memory: WebAssembly.Memory): void
}

export interface ImportOptions {
  readonly host: WasiHost
  readonly synchronous: boolean
  /** stdin, stdout and stderr, in that order, as the synchronous route answers them. */
  readonly standard: readonly Standard[]
  readonly returnOnExit: boolean
  readonly notStarted: () => Error
}

/** What a guest descriptor that is one of the three standard ones answers from: a file of the shim's table, else a stream. */
export interface Standard {
  readonly file?: number
  readonly input?: InputDescriptor
}

/**
 * The host's table with the standard descriptors answered here: fd_read from a stream stdin (the synchronous driver's own
 * is always at its end), and every call a regular file has where one was given. fd_renumber and fd_close keep track of
 * which guest descriptors are still standard ones.
 */
function withStandard (base: Readonly<Record<string, ImportFn>>, standard: readonly Standard[], memory: GuestMemory): Record<string, ImportFn> {
  const descriptors = new Map<number, Standard>(standard.map((entry, fd) => [fd, entry]))
  const call = (name: string, args: unknown[]): number => (base[name] as unknown as (...a: unknown[]) => number)(...args)
  const answered = (run: () => number): number => {
    try {
      return run()
    } catch (error) {
      return error instanceof RangeError ? Errno.FAULT : errnoFor(error)
    }
  }
  const table: Record<string, ImportFn> = { ...base }
  const files = fileCalls(memory)
  for (const [name, onFile] of Object.entries(files)) {
    table[name] = (fd: never, ...args: never[]) => {
      const entry = descriptors.get(fd)
      if (entry?.file === undefined) return call(name, [fd, ...args])
      return answered(() => (onFile as (...a: unknown[]) => number)(entry.file, ...args))
    }
  }
  table['fd_read'] = (fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number) => {
    const entry = descriptors.get(fd)
    if (entry?.file !== undefined) return answered(() => (files['fd_read'] as (...a: unknown[]) => number)(entry.file, iovsPtr, iovsLen, nreadPtr))
    const input = entry?.input
    if (input === undefined) return call('fd_read', [fd, iovsPtr, iovsLen, nreadPtr])
    return answered(() => {
      const iovecs = memory.iovecs(iovsPtr, iovsLen)
      const bytes = input.readSync(iovecs.reduce((sum, iov) => sum + iov.len, 0))
      memory.u32(nreadPtr, memory.scatter(iovecs, bytes))
      return Errno.SUCCESS
    })
  }
  // As in Node, a standard descriptor the program closes or renumbers over closes the file the caller gave.
  const release = (fd: number): void => {
    const file = descriptors.get(fd)?.file
    if (file !== undefined && fileOf(file) !== undefined) closeSync(file)
  }
  table['fd_close'] = (fd: number) => {
    const result = call('fd_close', [fd])
    if (result === Errno.SUCCESS) {
      release(fd)
      descriptors.delete(fd)
    }
    return result
  }
  table['fd_renumber'] = (from: number, to: number) => {
    const result = call('fd_renumber', [from, to])
    if (result === Errno.SUCCESS && from !== to) {
      release(to)
      const moved = descriptors.get(from)
      descriptors.delete(from)
      if (moved === undefined) descriptors.delete(to)
      else descriptors.set(to, moved)
    }
    return result
  }
  return table
}

export function nodeWasiImports (options: ImportOptions): Imports {
  const { host, synchronous } = options
  const memory = new GuestMemory()
  let bound = false
  const source = synchronous
    ? withStandard(host.syncFunctions as Record<string, ImportFn>, options.standard, memory)
    : host.functions
  const functions: Record<string, ImportFn> = {}
  for (const [name, fn] of Object.entries(source)) {
    functions[name] = (...args: never[]) => {
      if (!bound) throw options.notStarted()
      return fn(...args)
    }
  }
  if (!options.returnOnExit) {
    functions['proc_exit'] = (code: number) => {
      (globalThis.process as { exit: (code: number) => void }).exit(code)
      throw new WasiExit(code)
    }
  }
  return {
    table: synchronous ? functions : suspendingImports({ ...host, functions }),
    bind: (target) => {
      memory.bind(target)
      host.bindMemory(target)
      bound = true
    }
  }
}
