// A file, folder or link the kernel makes up: nothing of it is in any store, and its text is written when it is read.

import type { Kernel, OpenFile, Process } from '../../types.js'

/** Who asks. `/proc/self` and what a process may see depend on it. */
export interface Asker {
  readonly kernel: Kernel
  readonly process: Process
}

export type Content = string | Uint8Array

export interface MadeFileNode {
  readonly kind: 'file'
  read (asker: Asker): Content | Promise<Content>
  /** Only where Linux lets the owner of a process write; without it a write is EACCES. */
  write?: ((asker: Asker, data: Uint8Array) => void) | undefined
  /** Only root may open it, as `/etc/shadow`. */
  readonly secret?: boolean
  /** A file of `/proc` or `/sys` says size 0 and is read to its end. */
  readonly sized?: boolean
}

export interface MadeDirectory {
  readonly kind: 'dir'
  list (asker: Asker): Iterable<string> | Promise<Iterable<string>>
  child (name: string, asker: Asker): MadeNode | undefined | Promise<MadeNode | undefined>
  /** The path by which it is always the same folder, where this one is reached by a name such as `self`. */
  readonly canonical?: string
}

export interface MadeLink {
  readonly kind: 'link'
  /** What `readlink` answers. */
  target (asker: Asker): string
  /** Where the link leads in the made tree, for a walk that goes through it. */
  readonly through?: ((asker: Asker) => MadeNode | undefined) | undefined
  /** Opening it opens this open file, as `/proc/<pid>/fd/3` does. */
  readonly file?: ((asker: Asker) => OpenFile | undefined) | undefined
  /** An `open` of its own on the same bytes, where the file behind `file` can give one: its position starts at 0. */
  readonly reopen?: ((flags: number, rights: bigint) => OpenFile | undefined) | undefined
}

export type MadeNode = MadeFileNode | MadeDirectory | MadeLink

export const file = (read: MadeFileNode['read'], write?: MadeFileNode['write']): MadeFileNode => ({ kind: 'file', read, write })
export const text = (content: Content): MadeFileNode => file(() => content)
/** A file whose size `stat` tells, as one of `/etc` does. */
export const sized = (read: MadeFileNode['read']): MadeFileNode => ({ kind: 'file', read, sized: true })
export const link = (to: string | ((asker: Asker) => string), more: Pick<MadeLink, 'through' | 'file' | 'reopen'> = {}): MadeLink =>
  ({ kind: 'link', target: typeof to === 'string' ? () => to : to, ...more })

/** A folder of named children, each made when it is first looked at. */
export function folder (entries: Readonly<Record<string, MadeNode | (() => MadeNode)>>, canonical?: string): MadeDirectory {
  return {
    kind: 'dir',
    list: () => Object.keys(entries),
    child: (name) => {
      if (!Object.hasOwn(entries, name)) return undefined
      const entry = entries[name]!
      return typeof entry === 'function' ? entry() : entry
    },
    ...(canonical === undefined ? {} : { canonical })
  }
}

/** Lines, each ended. */
export const lines = (all: readonly string[]): string => all.length === 0 ? '' : `${all.join('\n')}\n`
