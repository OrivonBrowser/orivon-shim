// A file system held in the kernel's memory: one per mount, shared by every process of the family and gone with it. It
// has what orivon.fs lacks (inodes, hard links, times that are kept) and stops at a fixed number of bytes, as a tmpfs
// does. `/dev/shm` is one: the C library makes a named semaphore there by linking a temporary file to its name.

import { fail } from './errno.js'
import { Filetypes, type FullFilestat } from './filestat.js'
import { Positioned } from './positioned.js'

export const MEMORY_LIMIT = 256 * 1024 * 1024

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
}

export interface MemoryFileNode extends Common {
  readonly kind: 'file'
  /** At least `size` long; what is past `size` is zero. */
  data: Uint8Array
  size: number
  opens: number
}

export type MemoryNode =
  | MemoryFileNode
  | Common & { readonly kind: 'directory', readonly entries: Map<string, MemoryNode> }
  | Common & { readonly kind: 'link', readonly target: string }

type MemoryDirectory = Extract<MemoryNode, { kind: 'directory' }>

const utf8 = new TextEncoder()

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
  #inodes = 0n
  readonly root: MemoryDirectory

  constructor (limit = MEMORY_LIMIT) {
    this.#limit = limit
    this.root = this.#directory()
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

  targetOf (key: string): string | undefined {
    const node = this.find(key)
    return node?.kind === 'link' ? node.target : undefined
  }

  statOf (node: MemoryNode): FullFilestat {
    const filetype = node.kind === 'file' ? Filetypes.REGULAR_FILE : node.kind === 'directory' ? Filetypes.DIRECTORY : Filetypes.SYMBOLIC_LINK
    const size = node.kind === 'file' ? node.size : node.kind === 'link' ? utf8.encode(node.target).length : node.entries.size
    return { dev: this.device, ino: node.ino, filetype, nlink: BigInt(node.nlink), size: BigInt(size), ...node.times }
  }

  create (key: string): MemoryFileNode {
    const { folder, name } = this.#vacant(key)
    const node: MemoryFileNode = { kind: 'file', ino: ++this.#inodes, times: freshTimes(), nlink: 1, data: new Uint8Array(), size: 0, opens: 0 }
    folder.entries.set(name, node)
    touch(folder)
    return node
  }

  mkdir (key: string): void {
    const { folder, name } = this.#vacant(key)
    folder.entries.set(name, this.#directory())
    folder.nlink++
    touch(folder)
  }

  symlink (target: string, key: string): void {
    const { folder, name } = this.#vacant(key)
    folder.entries.set(name, { kind: 'link', ino: ++this.#inodes, times: freshTimes(), nlink: 1, target })
    touch(folder)
  }

  link (from: string, to: string): void {
    const node = this.need(from)
    if (node.kind === 'directory') fail('EPERM')
    const { folder, name } = this.#vacant(to)
    folder.entries.set(name, node)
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
    folder.entries.delete(name)
    folder.nlink--
    node.nlink = 0
    touch(folder)
  }

  unlink (key: string): void {
    if (key === '') fail('EBUSY')
    const { folder, name } = this.#parent(key)
    const node = folder.entries.get(name) ?? fail('ENOENT')
    if (node.kind === 'directory') fail('EISDIR')
    folder.entries.delete(name)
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
    source.folder.entries.delete(source.name)
    target.folder.entries.set(target.name, node)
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
    if (node.kind === 'file') this.#reclaim(node)
  }

  #reclaim (node: MemoryFileNode): void {
    if (node.nlink > 0 || node.opens > 0) return
    this.#used -= node.size
    node.size = 0
    node.data = new Uint8Array()
  }

  resize (node: MemoryFileNode, size: number): void {
    const growth = size - node.size
    if (growth > this.#limit - this.#used) fail('ENOSPC')
    if (size > node.data.length) {
      const data = new Uint8Array(Math.max(size, Math.min(node.data.length * 2, this.#limit)))
      data.set(node.data.subarray(0, node.size))
      node.data = data
    } else if (growth < 0) {
      node.data.fill(0, size, node.size)
    }
    node.size = size
    this.#used += growth
    touch(node)
  }

  open (node: MemoryFileNode, flags: number, rightsBase: bigint): MemoryFile {
    node.opens++
    return new MemoryFile(node, flags, rightsBase, this, () => {
      node.opens--
      this.#reclaim(node)
    })
  }
}

export class MemoryFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly node: MemoryFileNode
  readonly #fs: MemoryFs
  readonly #closed: () => void

  constructor (node: MemoryFileNode, flags: number, rightsBase: bigint, fs: MemoryFs, closed: () => void) {
    super(flags, rightsBase)
    this.node = node
    this.#fs = fs
    this.#closed = closed
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    return this.node.data.slice(offset, Math.min(offset + max, this.node.size))
  }

  protected async store (offset: number, data: Uint8Array, append: boolean): Promise<{ written: number, end: number }> {
    const at = append ? this.node.size : offset
    const end = at + data.length
    if (end > Number.MAX_SAFE_INTEGER) fail('EFBIG')
    this.#fs.resize(this.node, Math.max(end, this.node.size))
    this.node.data.set(data, at)
    return { written: data.length, end }
  }

  async size (): Promise<number> { return this.node.size }
  async setSize (length: number): Promise<void> { this.#fs.resize(this.node, length) }
  async sync (): Promise<void> {}
  release (): void { this.#closed() }
  async stat (): Promise<FullFilestat> { return this.#fs.statOf(this.node) }
}
