// The files a program brings with it outside the site's own folder: its libraries and data below `/usr/lib/<name>`, itself at
// `/usr/bin/<name>`. They stand among what the kernel makes of `/usr`, so a file the site's folder has at the same path comes
// first, nothing changes them, and only this family sees them. Nothing of them is written to the site's files.

import { isScript, isWasm, SHIPPED_MS, shippedMode } from '../../programs/format.js'
import type { FullFilestat } from '../filestat.js'
import type { MadeDirectory, MadeFileNode, MadeNode } from './node.js'

const ROOT = '/usr/'
const SHIPPED: Partial<FullFilestat> = { mtimNs: BigInt(SHIPPED_MS) * 1_000_000n }

type Folder = Map<string, Folder | MadeFileNode>

function nodeOf (bytes: Uint8Array, mode: number | undefined): MadeFileNode {
  // Only a program's or a script's: any other file is read as it is asked for.
  const runs = isWasm(bytes) || isScript(bytes)
  return { kind: 'file', read: () => bytes, about: { ...SHIPPED, size: BigInt(bytes.length), mode: shippedMode(bytes, mode), uid: 0, readOnly: true, ...(runs ? { whole: () => bytes } : {}) } }
}

/** A file somebody fetches when it is opened (worker/later-files.ts), as worker/served-files-fs.ts has those in the app's folder. */
export interface Distant {
  readonly stat: { readonly size: number, readonly mtimeMs: number, readonly mode?: number | undefined }
  read (offset: number, max: number): Promise<Uint8Array>
  opened?: () => void
  close?: () => void
}

function distantNode (file: Distant): MadeFileNode {
  const { size, mtimeMs, mode = 0o644 } = file.stat
  return {
    kind: 'file',
    read: async () => await file.read(0, size),
    open: () => {
      file.opened?.()
      return { read: async (offset, max) => await file.read(offset, max), close: () => { file.close?.() } }
    },
    about: { mtimNs: BigInt(mtimeMs) * 1_000_000n, size: BigInt(size), mode, uid: 0, readOnly: true }
  }
}

export class Brought {
  readonly root: Folder = new Map()

  constructor (files: ReadonlyArray<{ readonly path: string, readonly bytes: Uint8Array, readonly mode?: number }> = []) {
    for (const { path, bytes, mode } of files) this.add(path, bytes, mode)
  }

  /** `path` was checked where the page asked for it (child-process/in-page-checks.ts); what else comes here is refused all the same. */
  add (path: string, bytes: Uint8Array, mode?: number): void { this.#put(path, nodeOf(bytes, mode)) }

  addLater (path: string, file: Distant): void { this.#put(path, distantNode(file)) }

  #put (path: string, node: MadeFileNode): void {
    const parts = path.slice(ROOT.length).split('/')
    const name = parts.pop() as string
    if (!path.startsWith(ROOT) || [...parts, name].some((part) => part === '' || part === '.' || part === '..')) throw new Error(`${path} is no place for a file of a program: ${ROOT} is`)
    let folder = this.root
    for (const part of parts) {
      let next = folder.get(part)
      if (next === undefined) folder.set(part, next = new Map())
      if (!(next instanceof Map)) throw new Error(`${path} lies inside a file of the program`)
      folder = next
    }
    if (folder.has(name)) throw new Error(`${path} is given twice`)
    folder.set(name, node)
  }

  /** What is at `path`, absolute: a file, or a folder that others are in. */
  at (path: string): MadeFileNode | Folder | undefined {
    if (!path.startsWith(ROOT)) return undefined
    let at: Folder | MadeFileNode | undefined = this.root
    for (const part of path.slice(ROOT.length).split('/')) at = at instanceof Map ? at.get(part) : undefined
    return at
  }

  has (path: string): boolean { return this.at(path) !== undefined }

  isFolder (path: string): boolean { return this.at(path) instanceof Map }
}

/** A folder of the program's and, `behind` it, the one the kernel makes at the same path. */
function over (folder: Folder, behind: MadeDirectory | undefined): MadeDirectory {
  return {
    kind: 'dir',
    about: SHIPPED,
    list: async (asker) => new Set([...folder.keys(), ...behind === undefined ? [] : await behind.list(asker)]),
    child: async (name, asker) => {
      const own = folder.get(name)
      if (own !== undefined && !(own instanceof Map)) return own
      const next = await behind?.child(name, asker)
      return own === undefined ? next : over(own, next?.kind === 'dir' ? next : undefined)
    }
  }
}

/** The node at `path`, with what the kernel makes there (`made`) behind the program's own; a program's path is looked up in one step. */
export async function withBrought (brought: Brought | undefined, path: string, made: () => Promise<MadeNode | undefined>): Promise<MadeNode | undefined> {
  const own = path === '/usr' ? brought?.root : brought?.at(path)
  if (own === undefined) return await made()
  if (!(own instanceof Map)) return own
  const behind = await made()
  return over(own, behind?.kind === 'dir' ? behind : undefined)
}
