// What a call that changes a file's metadata changes: a file of the site (its record), a file of a memory mount (its
// node), a FIFO, or something a program does not own, which only refuses.

import { isPickedPath } from '../picked/place.js'
import { ptyTty } from '../pty/registry.js'
import { statIfPresent } from '../vfs/host.js'
import { IN } from '../events/masks.js'
import type { Call } from '../types.js'
import { DirectoryFile } from '../vfs/directory.js'
import { fail } from '../vfs/errno.js'
import { FifoFile, type FifoNode } from '../vfs/fifo.js'
import { RegularFile } from '../vfs/file.js'
import { Filetypes, type FullFilestat } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { MemoryFile, type MemoryNode } from '../vfs/memory.js'
import { holdTimes } from '../vfs/nodes.js'
import { modeOf } from './access.js'
import { eventPath, type Place } from '../vfs/places.js'
import { changeRecord, type FileRecord, keepSiteTimes, recordFor } from './record.js'

export interface Attributes {
  read (): Promise<ReadonlyMap<string, Uint8Array>>
  write (next: ReadonlyMap<string, Uint8Array>): Promise<void>
}

export interface Subject {
  readonly stat: FullFilestat
  /** Undefined where nothing keeps a mode, so only a refusal is possible. */
  readonly setMode?: (mode: number) => Promise<void>
  /** Moves the change time. */
  touch (): Promise<void>
  /** An undefined time stays what it is. The change time is `changedNs`. */
  setTimes (atimeNs: bigint | undefined, mtimeNs: bigint | undefined, changedNs: bigint): Promise<void>
  readonly attributes?: Attributes
  /** On a disk that keeps no extended attributes. */
  readonly noAttributes?: true
}

const nowNs = (): bigint => BigInt(Date.now()) * 1_000_000n

const encode = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const decode = (text: string): Uint8Array => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0))

/** Nothing is kept: a pipe, a socket, a terminal, or what root owns. */
function unkept (stat: FullFilestat, setMode?: (mode: number) => Promise<void>): Subject {
  return { stat, ...(setMode === undefined ? {} : { setMode }), async touch () {}, async setTimes () {} }
}

/** A file whose name another program took away during the call: it takes the change and keeps nothing. */
function unfound (stat: FullFilestat): Subject {
  return unkept(stat, async () => {})
}

function memorySubject (stat: FullFilestat, node: MemoryNode, told: () => void): Subject {
  const touch = (): void => { node.times.ctimNs = nowNs(); told() }
  if (stat.uid === 0) return unkept(stat)
  return {
    stat,
    async setMode (mode) { node.mode = mode; touch() },
    async touch () { touch() },
    async setTimes (atimeNs, mtimeNs, changedNs) {
      node.times.atimNs = atimeNs ?? node.times.atimNs
      node.times.mtimNs = mtimeNs ?? node.times.mtimNs
      node.times.ctimNs = changedNs
      told()
    },
    attributes: {
      async read () { return node.xattrs ?? new Map() },
      async write (next) { node.xattrs = new Map(next); touch() }
    }
  }
}

function fifoSubject (node: FifoNode): Subject {
  return {
    ...unkept(node.stat(), async (mode) => { node.mode = mode }),
    attributes: { async read () { return node.xattrs ?? new Map() }, async write (next) { node.xattrs = new Map(next) } }
  }
}

/** A file whose name is gone: what the node holds. */
function orphanSubject (stat: FullFilestat, file: RegularFile, told: () => void): Subject {
  const node = file.node
  const keep = (patch: FileRecord): void => {
    node.kept = { ...node.kept, ...patch }
    told()
  }
  return {
    ...unkept(stat, async (mode) => { keep({ mode }) }),
    async setTimes (atimeNs, mtimeNs) {
      holdTimes(node, await file.current(), atimeNs, mtimeNs)
      told()
    },
    attributes: {
      async read () { return new Map(Object.entries(node.kept?.xattrs ?? {}).map(([name, value]) => [name, decode(value)])) },
      async write (next) { keep({ xattrs: Object.fromEntries([...next].map(([name, value]) => [name, encode(value)])) }) }
    }
  }
}

/** A file or folder the person picked: its modes are what they are, as on FAT, and it keeps no attributes. */
async function pickedSubject (call: Call, stat: FullFilestat, key: string, told: () => void): Promise<Subject> {
  const vfs = vfsFor(call.kernel)
  const host = await statIfPresent(vfs.fs, key)
  if (host === undefined) return unfound(stat)
  return {
    stat,
    noAttributes: true,
    async setMode (mode) { if (mode !== (modeOf(stat) & 0o7777)) fail('EPERM') },
    async touch () {},
    async setTimes (atimeNs, mtimeNs) {
      holdTimes(vfs.nodes.of(key), host, atimeNs, mtimeNs)
      told()
    }
  }
}

/** A file or folder of the site, kept by its record. */
async function siteSubject (call: Call, stat: FullFilestat, key: string, told: () => void): Promise<Subject> {
  const vfs = vfsFor(call.kernel)
  const host = await statIfPresent(vfs.fs, key)
  if (host === undefined) return unfound(stat)
  const change = async (patch: (record: FileRecord) => FileRecord): Promise<void> => {
    await changeRecord(key, host, patch)
    told()
  }
  return {
    stat,
    async setMode (mode) { await change((record) => ({ ...record, mode })) },
    async touch () { await change((record) => record) },
    async setTimes (atimeNs, mtimeNs, changedNs) {
      await keepSiteTimes(key, host, atimeNs, mtimeNs, changedNs)
      told()
    },
    attributes: {
      async read () { return new Map(Object.entries((await recordFor(key))?.xattrs ?? {}).map(([name, value]) => [name, decode(value)])) },
      async write (next) {
        await change((record) => ({ ...record, xattrs: Object.fromEntries([...next].map(([name, value]) => [name, encode(value)])) }))
      }
    }
  }
}

function teller (call: Call, place: Place, stat: FullFilestat): () => void {
  const path = eventPath(place)
  return () => { if (path !== undefined) vfsFor(call.kernel).events.happened(path, stat.filetype === Filetypes.DIRECTORY, IN.ATTRIB) }
}

export async function pathSubject (call: Call, base: string, path: string, follow: boolean): Promise<Subject> {
  const vfs = vfsFor(call.kernel)
  const stat = await vfs.stat(base, path, follow, call)
  const { place } = await vfs.resolve(base, path, follow, call)
  const fifo = vfs.fifos.at(place)
  if (fifo !== undefined) return fifoSubject(fifo)
  if (place.kind === 'descriptor') return await fdSubject(call, place.fd)
  if (place.kind === 'memory') return memorySubject(stat, vfs.memory(place).need(place.key), teller(call, place, stat))
  if (place.kind === 'pty') {
    const tty = place.number === undefined ? undefined : ptyTty(call.kernel, place.number)
    return unkept(stat, async (mode) => { if (tty !== undefined) tty.mode = mode })
  }
  if (place.kind !== 'files' || stat.uid === 0 && place.key !== 'tmp') return unkept(stat)
  // The app's own folder keeps nothing: it is what the site's files are in.
  if (place.key === '.') return unkept(stat, async () => {})
  const kept = isPickedPath(place.key) ? pickedSubject : siteSubject
  return await kept(call, stat, place.key, teller(call, place, stat))
}

export async function fdSubject (call: Call, fd: number): Promise<Subject> {
  const vfs = vfsFor(call.kernel)
  const { file } = call.fds.need(fd)
  if (file.pathOnly === true) fail('EBADF')
  if (file instanceof DirectoryFile) return await pathSubject(call, '/', file.base(), true)
  const stat = await file.stat(call) as FullFilestat
  if (file instanceof RegularFile) {
    const { key } = file.node
    const told = (): void => { vfs.events.used(file, IN.ATTRIB) }
    if (key === undefined) return orphanSubject(stat, file, told)
    return await (isPickedPath(key) ? pickedSubject : siteSubject)(call, stat, key, told)
  }
  if (file instanceof MemoryFile) return memorySubject(stat, file.node, () => { vfs.events.used(file, IN.ATTRIB) })
  if (file instanceof FifoFile) return fifoSubject(file.node)
  // A pipe or a socket takes a mode and keeps none; a device is root's.
  return file.kind === 'device' ? unkept({ ...stat, uid: 0 }) : unkept(stat, async () => {})
}
