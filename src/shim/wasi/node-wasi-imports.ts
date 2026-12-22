// The `wasiImport` table of `new WASI`. Where the thread has synchronous files it holds plain functions a caller can pass
// to any instantiation; elsewhere the functions that may wait are JSPI suspending imports (instantiate.ts).

import type { WasiHost } from './host.js'
import { Errno, errnoFor } from './errno.js'
import { GuestMemory } from './memory.js'
import { WasiExit } from './termination.js'
import type { InputDescriptor } from './node-wasi-stdio.js'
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
  /** Read by fd_read on the synchronous route, where the host's own stdin always reads as ended. */
  readonly stdin: InputDescriptor
  readonly returnOnExit: boolean
  readonly notStarted: () => Error
}

/** The host's table with fd 0 read from `stdin`: fd_renumber and fd_close keep track of which descriptors are stdin. */
function withStdin (base: Readonly<Record<string, ImportFn>>, stdin: InputDescriptor, memory: GuestMemory): Record<string, ImportFn> {
  const descriptors = new Set<number>([0])
  const call = (name: string, args: number[]): number => (base[name] as (...a: number[]) => number)(...args)
  return {
    ...base,
    fd_read: (fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number) => {
      if (!descriptors.has(fd)) return call('fd_read', [fd, iovsPtr, iovsLen, nreadPtr])
      try {
        const iovecs = memory.iovecs(iovsPtr, iovsLen)
        const bytes = stdin.readSync(iovecs.reduce((sum, iov) => sum + iov.len, 0))
        memory.u32(nreadPtr, memory.scatter(iovecs, bytes))
        return Errno.SUCCESS
      } catch (error) {
        return error instanceof RangeError ? Errno.FAULT : errnoFor(error)
      }
    },
    fd_close: (fd: number) => {
      const result = call('fd_close', [fd])
      if (result === Errno.SUCCESS) descriptors.delete(fd)
      return result
    },
    fd_renumber: (from: number, to: number) => {
      const result = call('fd_renumber', [from, to])
      if (result === Errno.SUCCESS && from !== to) {
        if (descriptors.delete(from)) descriptors.add(to)
        else descriptors.delete(to)
      }
      return result
    }
  }
}

export function nodeWasiImports (options: ImportOptions): Imports {
  const { host, synchronous } = options
  const memory = new GuestMemory()
  let bound = false
  const source = synchronous
    ? withStdin(host.syncFunctions as Record<string, ImportFn>, options.stdin, memory)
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
