// The names Unix sockets of a family are found by. An abstract name is kept here; a path is a file of the family's file
// system that `stat` calls a socket, found by the file and not by the path, so a rename keeps it and an unlink drops it.

import { PathError } from '../../../wasi/fds.js'
import { Oflags } from '../../../wasi/preview1/flags.js'
import type { Call, Caller, Kernel } from '../types.js'
import { allows, MAY } from '../meta/access.js'
import { willCreate } from '../meta/create.js'
import { recordFor } from '../meta/record.js'
import { vfsFor } from '../vfs/index.js'
import { Filetypes } from '../vfs/filestat.js'
import { statIfPresent } from '../vfs/host.js'
import { RegularFile } from '../vfs/file.js'
import { MemoryFile } from '../vfs/memory.js'
import { openPath } from '../vfs/open.js'
import { placeOf } from '../vfs/places.js'
import { isPickedPath } from '../picked/place.js'
import { SOCKET_MARK } from '../vfs/socket-files.js'
import { recordOf, setRecord } from '../../../fs/records.js'
import { Right } from '../vfs/positioned.js'
import { isErrno } from '../vfs/errno.js'
import { E, failWith, fail } from './errnos.js'
import type { UnixName } from './sockaddr.js'
import type { UnixSocket } from './unix.js'
import { pageSocketTaken } from './page-server.js'

interface Names {
  readonly abstract: Map<string, UnixSocket>
  readonly files: WeakMap<object, UnixSocket>
  autobound: number
}

const families = new WeakMap<Kernel, Names>()

function namesOf (kernel: Kernel): Names {
  let names = families.get(kernel)
  if (names === undefined) families.set(kernel, names = { abstract: new Map(), files: new WeakMap(), autobound: 0 })
  return names
}

/** A free abstract name of five hex digits, as Linux's autobind picks one. */
export function autoName (kernel: Kernel): UnixName {
  const names = namesOf(kernel)
  for (;;) {
    names.autobound = (names.autobound + 1) & 0xfffff
    const name = names.autobound.toString(16).padStart(5, '0')
    if (!names.abstract.has(name)) return { kind: 'abstract', name }
  }
}

/** Takes the name for the socket, or fails with ADDRINUSE; answers how to give it back. */
export async function claim (call: Call, name: UnixName, socket: UnixSocket): Promise<() => void> {
  const names = namesOf(call.kernel)
  if (name.kind === 'abstract') {
    if (names.abstract.has(name.name)) fail('ADDRINUSE')
    names.abstract.set(name.name, socket)
    return () => { names.abstract.delete(name.name) }
  }
  if (name.kind !== 'path') return () => {}
  const vfs = vfsFor(call.kernel)
  // A socket file is a mark of ours in a file, which the person's folder does not get.
  const { place } = await vfs.resolve(call.process.cwd, name.path, false, call)
  if (place.kind === 'files' && isPickedPath(place.key)) fail('PERM')
  let file
  willCreate(call.thread, 0o777)
  try {
    file = await openPath(vfs, call, { base: call.process.cwd, path: name.path, follow: false, oflags: Oflags.CREAT | Oflags.EXCL, rights: Right.FD_WRITE, fdflags: 0 })
  } catch (error) {
    if (isErrno(error, 'EEXIST')) failWith(E.ADDRINUSE as number)
    throw error
  }
  let node: object | undefined
  if (file instanceof RegularFile) {
    vfs.nodes.hold(file.node)
    await file.write(call, SOCKET_MARK)
    file.node.socket = true
    node = file.node
    const { key } = file.node
    // A listing that says kinds says no size: this is how it knows which file to look at.
    if (key !== undefined) setRecord(key, { ...recordOf(key), socket: true })
  } else if (file instanceof MemoryFile) {
    file.node.socket = true
    node = file.node
  }
  await file.release()
  if (node !== undefined) names.files.set(node, socket)
  pageSocketTaken(call, name.path)
  const kept = node
  return () => { if (kept !== undefined && names.files.get(kept) === socket) names.files.delete(kept) }
}

/** EACCES for a path the program may not write: Linux asks that before whether it is a socket. */
function needWrite (mode: number | undefined): void {
  if (mode !== undefined && !allows({ mode, filetype: Filetypes.SOCKET }, MAY.WRITE)) fail('ACCES')
}

/** The socket a name leads to. A path that is not there is NOENT, one that may not be written ACCES; a name nobody holds is CONNREFUSED. */
export async function lookup (call: Caller, name: UnixName): Promise<UnixSocket> {
  const names = namesOf(call.kernel)
  if (name.kind === 'unnamed') fail('INVAL')
  if (name.kind === 'abstract') return names.abstract.get(name.name) ?? fail('CONNREFUSED')
  const vfs = vfsFor(call.kernel)
  const node = await vfs.at(call.process.cwd, name.path, true, async ({ place }) => {
    if (place.kind === 'memory') {
      const file = vfs.memory(place).need(place.key)
      needWrite(file.mode)
      return file
    }
    if (place.kind !== 'files') return undefined
    if (place.key !== '.' && await statIfPresent(vfs.fs, place.key) === undefined && placeOf(name.path).kind !== 'none') fail('NOENT')
    needWrite((await recordFor(place.key))?.mode)
    return vfs.nodes.find(place.key)
    // A program's own call has its descriptors, which `/proc/self/fd` names; a send of the kernel's own has none.
  }, 'fds' in call ? call as Call : undefined)
  return (node === undefined ? undefined : names.files.get(node)) ?? fail('CONNREFUSED')
}

/** Whether anything is at the path. */
export async function isThere (call: Call, name: UnixName): Promise<boolean> {
  try {
    await lookup(call, name)
    return true
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return false
    if (error instanceof PathError && (error.errno === E.CONNREFUSED || error.errno === E.ACCES)) return true
    throw error
  }
}
