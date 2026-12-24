// Changing who the program is, as Linux lets an ordinary user: to an id it already has, and no capabilities.

import { E } from '../errno.js'
import type { Call, Credentials } from '../types.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

/** The versions of `capget`'s header: how many data structures each has. */
const CAPABILITY_VERSIONS: Readonly<Record<number, number>> = { 0x19980330: 1, 0x20071026: 2, 0x20080522: 2 }
const NEWEST = 0x20080522

interface Kind {
  readonly own: (who: Credentials) => { real: number, effective: number, saved: number }
  readonly set: (who: Credentials, real: number, effective: number, saved: number) => void
}

const USER_ID: Kind = {
  own: (who) => ({ real: who.uid, effective: who.euid, saved: who.suid }),
  set: (who, real, effective, saved) => { who.uid = real; who.euid = effective; who.suid = saved }
}
const GROUP_ID: Kind = {
  own: (who) => ({ real: who.gid, effective: who.egid, saved: who.sgid }),
  set: (who, real, effective, saved) => { who.gid = real; who.egid = effective; who.sgid = saved }
}

/** `setuid` and `setgid`: the effective id, to the real or saved one. */
const setOne = (kind: Kind): LinuxHandler => (call, value) => {
  const id = int(value)
  if (id === -1) return -E.INVAL
  const { real, effective, saved } = kind.own(call.process.credentials)
  if (id !== real && id !== saved && id !== effective) return -E.PERM
  kind.set(call.process.credentials, real, id, saved)
  return 0
}

const setReal = (kind: Kind): LinuxHandler => (call, realArg, effectiveArg) => {
  const [asked, wanted] = [int(realArg), int(effectiveArg)]
  const { real, effective, saved } = kind.own(call.process.credentials)
  if (asked !== -1 && asked !== real && asked !== effective) return -E.PERM
  if (wanted !== -1 && wanted !== real && wanted !== effective && wanted !== saved) return -E.PERM
  const next = wanted === -1 ? effective : wanted
  const moved = asked !== -1 || (wanted !== -1 && wanted !== real)
  kind.set(call.process.credentials, asked === -1 ? real : asked, next, moved ? next : saved)
  return 0
}

const setAll = (kind: Kind): LinuxHandler => (call, ...args) => {
  const { real, effective, saved } = kind.own(call.process.credentials)
  const asked = args.slice(0, 3).map(int)
  if (asked.some((id) => id !== -1 && id !== real && id !== effective && id !== saved)) return -E.PERM
  const [r, e, s] = asked as [number, number, number]
  kind.set(call.process.credentials, r === -1 ? real : r, e === -1 ? effective : e, s === -1 ? saved : s)
  return 0
}

/** The file system id follows the effective one, and no other can be taken: what it was is the answer. */
const setFsId = (kind: Kind): LinuxHandler => (call) => kind.own(call.process.credentials).effective

/** `capget` and `capset` take `{ u32 version; int pid }` and `{ u32 effective, permitted, inheritable }` for each 32 capabilities. */
function capability (call: Call, header: number): { structures: number, pid: number } | number {
  const structures = CAPABILITY_VERSIONS[call.memory.readU32(header)]
  if (structures === undefined) {
    call.memory.u32(header, NEWEST)
    return -E.INVAL
  }
  const pid = call.memory.readU32(header + 4) | 0
  return pid < 0 ? -E.INVAL : { structures, pid }
}

const capget: LinuxHandler = (call, headerArg, dataArg) => {
  const data = pointer(dataArg)
  const asked = capability(call, pointer(headerArg))
  if (typeof asked === 'number') return data === 0 ? 0 : asked
  if (asked.pid !== 0 && !call.kernel.processes.has(asked.pid)) return -E.SRCH
  if (data !== 0) call.memory.bytes(data, asked.structures * 12).fill(0)
  return 0
}

const capset: LinuxHandler = (call, headerArg, dataArg) => {
  const asked = capability(call, pointer(headerArg))
  if (typeof asked === 'number') return asked
  if (asked.pid !== 0 && asked.pid !== call.process.pid) return -E.PERM
  const data = call.memory.bytes(pointer(dataArg), asked.structures * 12)
  return data.every((byte) => byte === 0) ? 0 : -E.PERM
}

export const linuxCredentials: LinuxCalls = {
  90: capget,
  91: capset,
  143: setReal(GROUP_ID),
  144: setOne(GROUP_ID),
  145: setReal(USER_ID),
  146: setOne(USER_ID),
  147: setAll(USER_ID),
  149: setAll(GROUP_ID),
  151: setFsId(USER_ID),
  152: setFsId(GROUP_ID),
  159: () => -E.PERM
}
