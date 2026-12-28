// A file system held in the kernel's memory: one per mount, shared by every process of the family and gone with it. It
// has what orivon.fs lacks (inodes, hard links, times that are kept) and stops at a fixed number of bytes, and at a fixed
// amount of names, as a tmpfs does. `/dev/shm` is one: the C library makes a named semaphore there by linking a temporary file to its name.

import type { OpenFile } from '../types.js'
import type { OwnViews } from '../shared/own-memory.js'
import { inOrder, toldResized, type Mappable } from './mapped.js'
import { IN } from '../events/masks.js'
import { fail } from './errno.js'
import { Filetypes, type FullFilestat } from './filestat.js'
import { Positioned } from './positioned.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

/** fcntl's F_SEAL_* bits. */
export const SEAL_SEAL = 1
export const SEAL_SHRINK = 2
export const SEAL_GROW = 4
export const SEAL_WRITE = 8
export const SEAL_FUTURE_WRITE = 16

export const MEMORY_LIMIT = 256 * 1024 * 1024
/** What the names, links and folders may take, beside the files' bytes. */
export const NAMES_LIMIT = 64 * 1024 * 1024
/** What one name costs before its own letters: the node, its times and its place in the folder. */
const NAME_COST = 512

/** Two bytes a letter, as the engine may hold a string. */
function costOf (name: string, node?: MemoryNode): number {
  return NAME_COST + 2 * name.length + (node?.kind === 'link' ? 2 * node.target.length : 0)
}

/** The device numbers of the memory file systems start after the site's files'. */
let nextDevice = 2n

export interface Times {
  atimNs: bigint
  mtimNs: bigint
  ctimNs: bigint
}

interface Common {
  readonly ino: bigint
  times: Times
  nlink: number
  /** Permission bits, set by chmod or at creation; undefined for the usual ones. */
  mode?: number
  xattrs?: Map<string, Uint8Array>
}

/** A device node: what opening it gives (../input/page-device.ts). */
export interface MemoryDevice {
  readonly rdev: bigint
  open (flags: number): OpenFile
}

export interface MemoryFileNode extends Common, Mappable {
  readonly kind: 'file'
  /** At least `size` long; what is past `size` is zero. */
  data: Uint8Array
  size: number
  opens: number
  /** A Unix socket was bound here. */
  socket?: boolean
  device?: MemoryDevice
  /** The seals of a `memfd_create` file (fcntl F_SEAL_*); undefined for any other file. */
  seals?: number
  /** Where programs hold its bytes in their own memory, and who is told of that (../shared/own-memory.ts). */
  own?: OwnViews
  /** Set once anything but zeros may be in `data`. */
  written?: boolean
}

export type MemoryNode =
  | MemoryFileNode
  | Common & { readonly kind: 'directory', readonly entries: Map<string, MemoryNode> }
  | Common & { readonly kind: 'link', readonly target: string }

type MemoryDirectory = Extract<MemoryNode, { kind: 'directory' }>


function now (): bigint {
  return BigInt(Date.now()) * 1_000_000n
}

function freshTimes (): Times {
  const at = now()
  return { atimNs: at, mtimNs: at, ctimNs: at }
}

function touch (node: MemoryNode): void {
  node.times.mtimNs = node.times.ctimNs = now()
}

function partsOf (key: string): string[] {
  return key === '' ? [] : key.split('/')
}

/** Every `key` is a path below the mount with no `.`, `..` or empty part; `''` is the mount itself. */
export class MemoryFs {
  readonly device = nextDevice++
  readonly #limit: number
  #used = 0
  #named = 0
  readonly #namesLimit: number
  #inodes = 0n
  readonly root: MemoryDirectory

  constructor (limit = MEMORY_LIMIT, namesLimit = NAMES_LIMIT) {
    this.#limit = limit
    this.#namesLimit = namesLimit
    this.root = this.#directory()
    // As a tmpfs: root's, and everyone may make names in it.
    this.root.mode = 0o1777
  }

  #directory (): MemoryDirectory {
    return { kind: 'directory', ino: ++this.#inodes, times: freshTimes(), nlink: 2, entries: new Map() }
  }

  find (key: string): MemoryNode | undefined {
    let node: MemoryNode = this.root
    for (const part of partsOf(key)) {
      if (node.kind !== 'directory') return undefined
      const next: MemoryNode | undefined = node.entries.get(part)
      if (next === undefined) return undefined
      node = next
    }
    return node
  }

  /** What is at `key`: ENOENT when nothing is, ENOTDIR when a part on the way is no folder. */
  need (key: string): MemoryNode {
    if (key === '') return this.root
    const { folder, name } = this.#parent(key)
    return folder.entries.get(name) ?? fail('ENOENT')
  }

  #parent (key: string): { folder: MemoryDirectory, name: string } {
    const parts = partsOf(key)
    const name = parts.pop() as string
    let folder = this.root
    for (const part of parts) {
      const next = folder.entries.get(part) ?? fail('ENOENT')
      if (next.kind !== 'directory') fail('ENOTDIR')
      folder = next
    }
    return { folder, name }
  }

  /** The folder a new name goes into; EEXIST when the name is taken. */
  #vacant (key: string): { folder: MemoryDirectory, name: string } {
    if (key === '') fail('EEXIST')
    const at = this.#parent(key)
    if (at.folder.entries.has(at.name)) fail('EEXIST')
    return at
  }

  /** Puts `node` in `folder` under `name`, or ENOSPC when the names have had their share. */
  #enter (folder: MemoryDirectory, name: string, node: MemoryNode): void {
    const cost = costOf(name, node)
    if (cost > this.#namesLimit - this.#named) fail('ENOSPC')
    this.#named += cost
    folder.entries.set(name, node)
  }

  #leave (folder: MemoryDirectory, name: string): void {
    const node = folder.entries.get(name)
    if (node === undefined) return
    this.#named -= costOf(name, node)
    folder.entries.delete(name)
  }

  targetOf (key: string): string | undefined {
    const node = this.find(key)
    return node?.kind === 'link' ? node.target : undefined
  }

  statOf (node: MemoryNode): FullFilestat {
    const device = node.kind === 'file' ? node.device : undefined
    const filetype = device !== undefined ? Filetypes.CHARACTER_DEVICE : node.kind === 'file' ? (node.socket === true ? Filetypes.SOCKET : Filetypes.REGULAR_FILE) : node.kind === 'directory' ? Filetypes.DIRECTORY : Filetypes.SYMBOLIC_LINK
    const size = node.kind === 'file' ? node.size : node.kind === 'link' ? bytesOfText(node.target).length : node.entries.size
    return {
      dev: this.device, ino: node.ino, filetype, nlink: BigInt(node.nlink), size: BigInt(size), ...node.times,
      ...(node.mode === undefined ? {} : { mode: node.mode }), ...(node === this.root || device !== undefined ? { uid: 0 } : {}),
      ...(device === undefined ? {} : { rdev: device.rdev })
    }
  }

  create (key: string): MemoryFileNode {
    const { folder, name } = this.#vacant(key)
    const node: MemoryFileNode = { kind: 'file', ino: ++this.#inodes, times: freshTimes(), nlink: 1, data: new Uint8Array(), size: 0, opens: 0 }
    this.#enter(folder, name, node)
    touch(folder)
    return node
  }

  /** Gives a file that has no name one, which `linkat` of an O_TMPFILE file does. */
  adopt (node: MemoryFileNode, key: string): void {
    const { folder, name } = this.#vacant(key)
    this.#enter(folder, name, node)
    node.nlink++
    touch(folder)
  }

  mkdir (key: string): void {
    const { folder, name } = this.#vacant(key)
    this.#enter(folder, name, this.#directory())
    folder.nlink++
    touch(folder)
  }

  symlink (target: string, key: string): void {
    const { folder, name } = this.#vacant(key)
    this.#enter(folder, name, { kind: 'link', ino: ++this.#inodes, times: freshTimes(), nlink: 1, target })
    touch(folder)
  }

  link (from: string, to: string): void {
    const node = this.need(from)
    if (node.kind === 'directory') fail('EPERM')
    const { folder, name } = this.#vacant(to)
    this.#enter(folder, name, node)
    node.nlink++
    node.times.ctimNs = now()
    touch(folder)
  }

  rmdir (key: string): void {
    if (key === '') fail('EBUSY')
    const { folder, name } = this.#parent(key)
    const node = folder.entries.get(name) ?? fail('ENOENT')
    if (node.kind !== 'directory') fail('ENOTDIR')
    if (node.entries.size > 0) fail('ENOTEMPTY')
    this.#leave(folder, name)
    folder.nlink--
    node.nlink = 0
    touch(folder)
  }

  unlink (key: string): void {
    if (key === '') fail('EBUSY')
    const { folder, name } = this.#parent(key)
    const node = folder.entries.get(name) ?? fail('ENOENT')
    if (node.kind === 'directory') fail('EISDIR')
    this.#leave(folder, name)
    this.#unnamed(node)
    touch(folder)
  }

  /** Answers false when both names already are the one file, which Linux leaves alone. */
  rename (from: string, to: string): boolean {
    if (from === '' || to === '') fail('EBUSY')
    const source = this.#parent(from)
    const node = source.folder.entries.get(source.name) ?? fail('ENOENT')
    if (to.startsWith(`${from}/`)) fail('EINVAL')
    const target = this.#parent(to)
    const old = target.folder.entries.get(target.name)
    if (old === node) return false
    // Before anything is taken away: a longer name may not fit where the old one did.
    const freed = costOf(source.name, node) + (old === undefined ? 0 : costOf(target.name, old))
    if (costOf(target.name, node) > this.#namesLimit - this.#named + freed) fail('ENOSPC')
    if (old !== undefined) {
      if (node.kind === 'directory' && old.kind !== 'directory') fail('ENOTDIR')
      if (old.kind === 'directory') {
        if (node.kind !== 'directory') fail('EISDIR')
        if (old.entries.size > 0) fail('ENOTEMPTY')
        target.folder.nlink--
        old.nlink = 0
      } else {
        this.#unnamed(old)
      }
    }
    // The old names go first, so that a rename in a full file system still has room for the new one.
    this.#leave(source.folder, source.name)
    this.#leave(target.folder, target.name)
    this.#enter(target.folder, target.name, node)
    if (node.kind === 'directory') {
      source.folder.nlink--
      target.folder.nlink++
    }
    node.times.ctimNs = now()
    touch(source.folder)
    touch(target.folder)
    return true
  }

  names (key: string): string[] {
    const node = this.need(key)
    return node.kind === 'directory' ? [...node.entries.keys()] : fail('ENOTDIR')
  }

  #unnamed (node: MemoryNode): void {
    node.nlink--
    node.times.ctimNs = now()
    if (node.kind === 'file') this.reclaim(node)
  }

  /** Frees the bytes of a file that has neither a name nor a descriptor. */
  reclaim (node: MemoryFileNode): void {
    if (node.nlink > 0 || node.opens > 0) return
    this.#used -= node.data.length
    node.size = 0
    node.data = new Uint8Array()
    node.own?.forget()
  }

  /** What is held is each file's buffer, which is what the bound counts: a file cut short gives the rest back. */
  resize (node: MemoryFileNode, size: number): void {
    const held = node.data.length
    const free = this.#limit - this.#used
    if (size > held) {
      if (size - held > free) fail('ENOSPC')
      // Room to grow into, where there is some.
      const data = new Uint8Array(Math.max(size, Math.min(held * 2, held + free)))
      data.set(node.data.subarray(0, node.size))
      node.data = data
    } else if (size < held / 2) {
      node.data = node.data.slice(0, size)
    } else if (size < node.size) {
      node.data.fill(0, size, node.size)
    }
    this.#used += node.data.length - held
    node.size = size
    touch(node)
    node.own?.resized(size)
  }

  open (node: MemoryFileNode, flags: number, rightsBase: bigint): MemoryFile {
    node.opens++
    return new MemoryFile(node, flags, rightsBase, this, () => {
      node.opens--
      this.reclaim(node)
    })
  }
}

export class MemoryFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  override readonly node: MemoryFileNode
  readonly #fs: MemoryFs
  readonly #closed: () => void

  constructor (node: MemoryFileNode, flags: number, rightsBase: bigint, fs: MemoryFs, closed: () => void) {
    super(flags, rightsBase)
    this.node = node
    this.#fs = fs
    this.#closed = closed
  }

  /** Another open file on the same node, as `open` of `/proc/self/fd/N` makes. */
  reopen (flags: number, rightsBase: bigint): MemoryFile {
    return this.#fs.open(this.node, flags, rightsBase)
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    const out = this.node.data.slice(offset, Math.min(offset + max, this.node.size))
    this.node.own?.read(out, offset)
    return out
  }

  get seals (): number | undefined { return this.node.seals }

  addSeals (seals: number): void {
    if (this.node.seals === undefined) fail('EINVAL')
    if ((this.node.seals & SEAL_SEAL) !== 0 || !this.writable) fail('EPERM')
    // As Linux: a mapping that writes holds off the seal against all writes, not the one against future ones.
    if ((seals & SEAL_WRITE) !== 0 && this.node.mapped?.mappedForWriting === true) fail('EBUSY')
    this.node.seals |= seals
  }

  override get writeSealed (): boolean { return ((this.node.seals ?? 0) & (SEAL_WRITE | SEAL_FUTURE_WRITE)) !== 0 }

  /** The seals do not stop what an earlier mapping changed: it was allowed when the file was mapped. */
  protected override async storeBack (offset: number, data: Uint8Array): Promise<unknown> {
    this.#put(offset, data)
    return undefined
  }

  #put (at: number, data: Uint8Array): void {
    this.#fs.resize(this.node, Math.max(at + data.length, this.node.size))
    this.node.data.set(data, at)
    this.node.written = true
    this.node.own?.write(data, at)
  }

  /** The same file opened again, with a position of its own. */
  again (flags: number, rightsBase: bigint): MemoryFile {
    this.node.opens++
    return new MemoryFile(this.node, flags, rightsBase, this.#fs, () => {
      this.node.opens--
      this.#fs.reclaim(this.node)
    })
  }

  protected async store (offset: number, data: Uint8Array, append: boolean): Promise<{ written: number, end: number }> {
    const at = append ? this.node.size : offset
    const end = at + data.length
    if (end > Number.MAX_SAFE_INTEGER) fail('EFBIG')
    const seals = this.node.seals ?? 0
    if ((seals & (SEAL_WRITE | SEAL_FUTURE_WRITE)) !== 0 || ((seals & SEAL_GROW) !== 0 && end > this.node.size)) fail('EPERM')
    this.#put(at, data)
    return { written: data.length, end }
  }

  async size (): Promise<number> { return this.node.size }
  async setSize (length: number): Promise<void> {
    const seals = this.node.seals ?? 0
    if (((seals & SEAL_SHRINK) !== 0 && length < this.node.size) || ((seals & SEAL_GROW) !== 0 && length > this.node.size)) fail('EPERM')
    await inOrder(this.node, async () => {
      this.#fs.resize(this.node, length)
      toldResized(this.node, length)
    })
    this.onUse?.(IN.MODIFY)
  }
  async sync (): Promise<void> {}
  release (): void { this.#closed() }
  async stat (): Promise<FullFilestat> { return this.#fs.statOf(this.node) }
}
