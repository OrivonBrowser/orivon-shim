// What the computer is, from what a page may read anyway; whoever starts a kernel may hand in fixed numbers.

import { bytesHeld } from '../../../memory-size.js'
import type { Kernel, KernelOptions } from '../../types.js'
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

/** Where the page does not say when the computer started: a second before this Worker, and one number for its life. */
const BOOTED = performance.timeOrigin - 1000

/**
 * The moment the computer is taken to have started, in ms since the epoch (../../../../worker/computer-start.ts). A program keys
 * a process by its pid and its start time from that moment, so it must not move, and the steady clocks count from it.
 */
export const bootTime = (kernel: { readonly options: Pick<KernelOptions, 'started'> }): number => kernel.options.started ?? BOOTED

/** The same by the wall clock, in whole seconds: what that one was set or corrected by since, or the time the computer slept, is in it, as on Linux. */
export function bootSecond (kernel: Parameters<typeof bootTime>[0]): number {
  const ahead = Math.round((Date.now() - performance.timeOrigin - performance.now()) / 1000)
  return Math.floor(bootTime(kernel) / 1000) + ahead
}

/** Seconds this computer is taken to have run: never 0. */
export function uptimeSeconds (kernel: Parameters<typeof bootTime>[0]): number {
  return (performance.timeOrigin + performance.now() - bootTime(kernel)) / 1000
}

export function memoryUsed (kernel: Kernel): number {
  let used = 0
  for (const process of kernel.processes.values()) if (process.status === undefined) used += bytesHeld(process)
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
