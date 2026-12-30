// What the computer is: `uname` and `sysinfo`.

import { machineOf, memoryUsed, running, uptimeSeconds } from '../vfs/made/machine.js'
import { memoryFigures, UNAME } from '../vfs/made/proc/system.js'
import type { Call } from '../types.js'
import type { LinuxCalls } from './linux.js'

const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

/** `struct utsname`: six fields of 65 bytes. */
const FIELD = 65

function uname (call: Call, at: number): number {
  const out = call.memory.bytes(at, FIELD * 6)
  out.fill(0)
  const fields = [UNAME.sysname, machineOf(call.kernel).hostname, UNAME.release, UNAME.version, UNAME.machine, '(none)']
  fields.forEach((field, i) => { out.set(new TextEncoder().encode(field).subarray(0, FIELD - 1), i * FIELD) })
  return 0
}

/**
 * `struct sysinfo`: uptime 0, loads 4 (three, in 65536ths), totalram 16, freeram 20, sharedram 24, bufferram 28,
 * totalswap 32, freeswap 36, procs 40 (16 bits), totalhigh 44, freehigh 48, mem_unit 52, then 256 bytes unused.
 */
function sysinfo (call: Call, at: number): number {
  const machine = machineOf(call.kernel)
  const { total, free } = memoryFigures(machine, memoryUsed(call.kernel))
  // As Linux on a 32-bit computer with more memory than a long counts: in units larger than a byte.
  const unit = total > 0xffffffff ? 4096 : 1
  const { running: busy, threads } = running(call.kernel)
  call.memory.bytes(at, 312).fill(0)
  const load = Math.min(0xffffffff, busy * 65536)
  const words = [Math.floor(uptimeSeconds(call.kernel)), load, load, load, Math.floor(total / unit), Math.floor(free / unit)]
  words.forEach((word, i) => { call.memory.u32(at + i * 4, word) })
  new DataView(call.memory.bytes(at + 40, 2).buffer, call.memory.bytes(at + 40, 2).byteOffset, 2).setUint16(0, Math.min(0xffff, threads), true)
  call.memory.u32(at + 52, unit)
  return 0
}

export const linuxComputer: LinuxCalls = {
  160: (call, at) => uname(call, pointer(at)),
  179: (call, at) => sysinfo(call, pointer(at))
}
