// What the computer is, from what a page may read anyway; whoever starts a kernel may hand in fixed numbers.

import type { Kernel } from '../../types.js'
import type { KernelProcess } from '../../process.js'

export interface Machine {
  readonly processors: number
  /** Bytes of memory the computer is taken to have. */
  readonly memory: number
  /** An IANA zone name. */
  readonly timeZone: string
  readonly languages: readonly string[]
  readonly hostname: string
}

const GIB = 1024 ** 3
/** A browser that tells nothing: an ordinary computer. */
const DEFAULT_MEMORY = 4 * GIB

interface PageFacts {
  navigator?: { hardwareConcurrency?: number, deviceMemory?: number, languages?: readonly string[] }
  location?: { hostname?: string }
}

let zone: string | undefined
/** The browser's own, asked for once and where somebody wants it: the first question takes the engine some fifteen milliseconds, and every program asks what its computer is as it starts. */
const ownZone = (): string => zone ??= new Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'

export function machineOf (kernel: Kernel): Machine {
  const given = kernel.options.machine ?? {}
  const page = globalThis as unknown as PageFacts
  const gigabytes = page.navigator?.deviceMemory
  return {
    processors: Math.max(1, given.processors ?? kernel.options.processors ?? page.navigator?.hardwareConcurrency ?? 1),
    memory: given.memory ?? (gigabytes === undefined ? DEFAULT_MEMORY : gigabytes * GIB),
    get timeZone () { return given.timeZone ?? ownZone() },
    languages: given.languages ?? page.navigator?.languages ?? ['en-US'],
    hostname: given.hostname ?? (page.location?.hostname || 'localhost')
  }
}

/**
 * The moment the computer is taken to have started, in ms since the epoch: a second before this Worker, and one number
 * for its life. A program keys a process by its pid and its start time from that moment, so it must not move.
 */
const BOOTED = performance.timeOrigin - 1000

/** Seconds this computer is taken to have run: never 0. */
export function uptimeSeconds (): number {
  return (performance.timeOrigin + performance.now() - BOOTED) / 1000
}

export const bootTime = (): number => BOOTED

export function memoryUsed (kernel: Kernel): number {
  let used = 0
  for (const process of kernel.processes.values()) if (process.status === undefined) used += process.rawMemory.buffer.byteLength
  return used
}

/** Threads that compute rather than wait: what a load average counts. */
export function running (kernel: Kernel): { running: number, threads: number, latest: number } {
  let count = 0
  let threads = 0
  let latest = 0
  for (const process of kernel.processes.values()) {
    latest = Math.max(latest, process.pid)
    for (const thread of process.threads.values()) {
      threads++
      if (!thread.waiting && (process as KernelProcess).job.stopped === 0) count++
    }
  }
  return { running: count, threads, latest }
}
