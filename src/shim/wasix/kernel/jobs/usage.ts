// What a process used, as `struct rusage` has it: time outside calls (all of it counted as user time), the size of its
// memory, and nothing for what a browser does not tell.

import { bytesHeld } from '../../memory-size.js'
import type { KernelProcess } from '../process.js'
import type { Call, Kernel } from '../types.js'

/** ru_utime 0, ru_stime 16 (each a 64-bit seconds and a 64-bit microseconds), then 30 longs from 32. */
export const RUSAGE_BYTES = 32 + 30 * 4

export const memoryKb = (process: KernelProcess): number =>
  process.status === undefined ? Math.ceil(bytesHeld(process) / 1024) : 0

export function writeUsageOf (call: Call, at: number, milliseconds: number, maxKb: number): void {
  call.memory.bytes(at, RUSAGE_BYTES).fill(0)
  const micros = BigInt(Math.round(milliseconds * 1000))
  call.memory.u64(at, micros / 1_000_000n)
  call.memory.u64(at + 8, micros % 1_000_000n)
  call.memory.u32(at + 32, maxKb)
}

/** What a process has used of the processor so far; what it had used when it ended. */
export const cpuMsOf = (process: KernelProcess): number => process.status === undefined ? process.cpu.total() : process.attributes.cpuMs

const collected = new WeakMap<Kernel, number>()

/** `process` leaves the table of processes: what it used stays a part of what the computer did. */
export function keepUsed (kernel: Kernel, process: KernelProcess): void {
  collected.set(kernel, (collected.get(kernel) ?? 0) + cpuMsOf(process))
}

/** What the family has used of the processors since it began, those that are gone included: `/proc/stat` only grows. */
export function familyCpuMs (kernel: Kernel): number {
  let sum = collected.get(kernel) ?? 0
  for (const process of kernel.processes.values()) sum += cpuMsOf(process as KernelProcess)
  return sum
}

export function writeUsage (call: Call, at: number, of: KernelProcess): void {
  writeUsageOf(call, at, cpuMsOf(of), of.attributes.childMaxKb)
}
