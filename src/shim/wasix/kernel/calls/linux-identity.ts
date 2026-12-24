// Who the program is: its ids, groups and file creation mask, by their asm-generic numbers. An id is 32 bits.

import { E } from '../errno.js'
import { linuxCredentials } from './linux-credentials.js'
import type { Call } from '../types.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

/** Writes the three of `getresuid` or `getresgid`; a pointer outside the memory writes none. */
function three (call: Call, pointers: readonly bigint[], ids: readonly number[]): number {
  const at = pointers.map(pointer)
  for (const address of at) call.memory.bytes(address, 4)
  at.forEach((address, i) => { call.memory.u32(address, ids[i] as number) })
  return 0
}

const getgroups: LinuxHandler = (call, size, list) => {
  const { groups } = call.process.credentials
  const room = int(size)
  if (room < 0 || (room > 0 && room < groups.length)) return -E.INVAL
  if (room > 0) groups.forEach((group, i) => { call.memory.u32(pointer(list) + i * 4, group) })
  return groups.length
}

export const linuxIdentity: LinuxCalls = {
  ...linuxCredentials,
  148: (call, ruid, euid, suid) => {
    const who = call.process.credentials
    return three(call, [ruid, euid, suid], [who.uid, who.euid, who.suid])
  },
  150: (call, rgid, egid, sgid) => {
    const who = call.process.credentials
    return three(call, [rgid, egid, sgid], [who.gid, who.egid, who.sgid])
  },
  158: getgroups,
  166: (call, mask) => {
    const before = call.process.umask
    call.process.umask = int(mask) & 0o777
    return before
  },
  174: (call) => call.process.credentials.uid,
  175: (call) => call.process.credentials.euid,
  176: (call) => call.process.credentials.gid,
  177: (call) => call.process.credentials.egid
}
