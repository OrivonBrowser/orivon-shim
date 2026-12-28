// Extended attributes, by Linux's numbers, as ext4 answers an ordinary user. `user.*` is kept with the file (its record,
// or its node in a memory mount); the namespaces only root or the file system writes answer as they do there.

import { turns } from '../../../fs/rename-over-open.js'
import { USER } from '../../../user.js'
import { E, fail } from '../errno.js'
import { allows, MAY } from '../meta/access.js'
import { fdSubject, pathSubject, type Subject } from '../meta/subject.js'
import type { Call } from '../types.js'
import { Filetypes } from '../vfs/filestat.js'
import { int, lengthAt, pathAt, pointer } from './linux-files.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

const XATTR_CREATE = 1
const XATTR_REPLACE = 2
/** Linux's `XATTR_NAME_MAX` and `XATTR_SIZE_MAX`, and the room a 4 KiB block of ext4 leaves for names and values. */
const NAME_MOST = 255
const SIZE_MOST = 65_536
const ROOM = 4040
/** The sysroot's ENODATA, which preview1 has no number for. */
const ENODATA = 217

const utf8 = new TextEncoder()
const text = new TextDecoder()

/** A change reads the whole set and writes it back, so one is made at a time: each on what the one before left. */
const inTurn = turns()

type Holder = 'path' | 'link' | 'fd'

async function subjectOf (call: Call, holder: Holder, target: bigint): Promise<Subject> {
  if (holder === 'fd') return await fdSubject(call, int(target))
  const path = pathAt(call, target)
  if (path === '') throw fail(E.NOENT)
  return await pathSubject(call, call.process.cwd, path, holder === 'path')
}

/** The name, or the errno Linux answers for one it refuses. */
function nameAt (call: Call, ptr: bigint): string | number {
  const at = pointer(ptr)
  const length = lengthAt(call, at, NAME_MOST)
  if (length === 0 || length > NAME_MOST) return -E.RANGE
  return text.decode(call.memory.bytes(at, length).slice())
}

const holdsUser = (subject: Subject): boolean =>
  subject.stat.filetype === Filetypes.REGULAR_FILE || subject.stat.filetype === Filetypes.DIRECTORY

/** What refuses `name` on this file, or 0 where it is one that is kept. */
function refusal (subject: Subject, name: string, writing: boolean): number {
  if (subject.noAttributes === true) return -E.NOTSUP
  const namespace = name.slice(0, name.indexOf('.') + 1)
  if (namespace === 'user.') {
    if (name === namespace) return -E.INVAL
    if (!holdsUser(subject)) return writing ? -E.PERM : -ENODATA
    return 0
  }
  if (namespace === 'trusted.' || namespace === 'security.') return writing ? -E.PERM : -ENODATA
  return -E.NOTSUP
}

const permitted = (subject: Subject, wanted: number): boolean => allows(subject.stat, wanted)

const setxattr = (holder: Holder): LinuxHandler => async (call, target, namePtr, value, size, flags) => {
  if ((int(flags) & ~(XATTR_CREATE | XATTR_REPLACE)) !== 0) return -E.INVAL
  const name = nameAt(call, namePtr)
  if (typeof name === 'number') return name
  const length = Number(BigInt.asUintN(32, size))
  if (length > SIZE_MOST) return -E['2BIG']
  const data = call.memory.bytes(pointer(value), length).slice()
  const subject = await subjectOf(call, holder, target)
  if (subject.readOnly === true) return -E.ROFS
  const refused = refusal(subject, name, true)
  if (refused !== 0) return refused
  if (!permitted(subject, MAY.WRITE)) return -E.ACCES
  const { attributes } = subject
  if (attributes === undefined || (subject.stat.uid ?? USER.uid) !== USER.uid) return -E.PERM
  return await inTurn(async () => {
    const held = new Map(await attributes.read())
    if (held.has(name) && (int(flags) & XATTR_CREATE) !== 0) return -E.EXIST
    if (!held.has(name) && (int(flags) & XATTR_REPLACE) !== 0) return -ENODATA
    held.set(name, data)
    let used = 0
    for (const [key, bytes] of held) used += utf8.encode(key).length + bytes.length
    if (used > ROOM) return -E.NOSPC
    await attributes.write(held)
    return 0
  })
}

/** Copies `data` out as `getxattr` and `listxattr` do: a size of 0 only asks how long it is. */
function answer (call: Call, to: bigint, size: bigint, data: Uint8Array): number {
  const room = Number(BigInt.asUintN(32, size))
  if (room === 0) return data.length
  if (room < data.length) return -E.RANGE
  call.memory.bytes(pointer(to), data.length).set(data)
  return data.length
}

const getxattr = (holder: Holder): LinuxHandler => async (call, target, namePtr, value, size) => {
  const name = nameAt(call, namePtr)
  if (typeof name === 'number') return name
  const subject = await subjectOf(call, holder, target)
  const refused = refusal(subject, name, false)
  if (refused !== 0) return refused
  if (name.startsWith('user.') && !permitted(subject, MAY.READ)) return -E.ACCES
  const data = (await subject.attributes?.read())?.get(name)
  return data === undefined ? -ENODATA : answer(call, value, size, data)
}

const listxattr = (holder: Holder): LinuxHandler => async (call, target, list, size) => {
  const subject = await subjectOf(call, holder, target)
  const names = [...(await subject.attributes?.read())?.keys() ?? []]
  return answer(call, list, size, utf8.encode(names.map((name) => `${name}\0`).join('')))
}

const removexattr = (holder: Holder): LinuxHandler => async (call, target, namePtr) => {
  const name = nameAt(call, namePtr)
  if (typeof name === 'number') return name
  const subject = await subjectOf(call, holder, target)
  if (subject.readOnly === true) return -E.ROFS
  const refused = refusal(subject, name, true)
  if (refused !== 0) return refused
  if (!permitted(subject, MAY.WRITE)) return -E.ACCES
  return await inTurn(async () => {
    const held = new Map(await subject.attributes?.read() ?? [])
    if (!held.delete(name)) return -ENODATA
    await subject.attributes?.write(held)
    return 0
  })
}

export const linuxXattr: LinuxCalls = {
  5: setxattr('path'),
  6: setxattr('link'),
  7: setxattr('fd'),
  8: getxattr('path'),
  9: getxattr('link'),
  10: getxattr('fd'),
  11: listxattr('path'),
  12: listxattr('link'),
  13: listxattr('fd'),
  14: removexattr('path'),
  15: removexattr('link'),
  16: removexattr('fd')
}
