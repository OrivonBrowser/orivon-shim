// A file that is mapped into the arena: what every read and write of it goes through, so that a change through memory
// and one through a call are each seen by the other at once (kernel/shared/files.ts keeps the bytes).

import type { ThreadCopy } from './thread-copies.js'

export interface Mapped {
  /** The bytes of a read of a file `size` long, or undefined where the mapping does not hold them. */
  read (offset: number, max: number, size: number): Uint8Array | undefined
  /** A write stored these bytes; from a copy, which changed only some, with what was there `before`. */
  wrote (offset: number, data: Uint8Array, before?: Uint8Array): void
  /** The file was made `length` long. */
  resized (length: number): void
  /** Where the mapped bytes end: a write from there on touches none of them. */
  readonly end: number
  /** Mapped where a program may write through it. */
  readonly mappedForWriting?: boolean
  /** Runs `task` after the write-backs and the changes of length already under way. */
  ordered<T> (task: () => Promise<T>): Promise<T>
}

/** The copy of a file a program without the arena maps it as (kernel/shared/copy.ts). */
export interface StoredCopies {
  /** Writes to the file what the program stored in the bytes from `from` to `to`. */
  write (from: number, to: number): Promise<void>
  /** The file was given these bytes; from another mapping, which changed only some, with what was there `before`. */
  wrote? (offset: number, data: Uint8Array, before?: Uint8Array): void
  /** The file was made `length` long. */
  resized? (length: number): void
}

/** What the open files of one file share. */
export interface Mappable {
  mapped?: Mapped | undefined
  copies?: readonly StoredCopies[] | undefined
  /** What the program's threads read of it by themselves (thread-copies.ts), given up as the file is mapped. */
  copy?: ThreadCopy | undefined
  /** The change under way of a file with copies: each reads what is there and writes it back, so two at once would undo one. */
  storing?: Promise<unknown>
  /** The changes under way that began while the file had no copy, and so in no turn. */
  changing?: Set<Promise<unknown>>
}

/** Writes what programs stored in the bytes from `from` to `to` of their copies, but for the one that asks. */
export async function storesOf (node: Mappable | undefined, from = 0, to = Infinity, but?: StoredCopies): Promise<void> {
  for (const copy of node?.copies ?? []) if (copy !== but) await copy.write(from, to)
}

/** Tells every mapping of the file what a write put there, but the copy it came from. */
export function toldWritten (node: Mappable | undefined, offset: number, data: Uint8Array, before?: Uint8Array, but?: StoredCopies): void {
  node?.mapped?.wrote(offset, data, before)
  for (const copy of node?.copies ?? []) if (copy !== but) copy.wrote?.(offset, data, before)
}

/** Tells every mapping of the file its new length. */
export function toldResized (node: Mappable | undefined, length: number): void {
  node?.mapped?.resized(length)
  for (const copy of node?.copies ?? []) copy.resized?.(length)
}

/** `task` once every change of the file under way is done, with none begun meanwhile. It may not read through `readAt`, which waits here. */
export async function storingAlone<T> (node: Mappable, task: () => Promise<T>): Promise<T> {
  const before = [node.storing, ...node.changing ?? []]
  const result = Promise.allSettled(before).then(task)
  node.storing = result.catch(() => {})
  return await result
}

/**
 * `task`, which changes the bytes from `from` to `to`, after what programs stored there before it: written later, that
 * would undo the change.
 */
export async function afterStores<T> (node: Mappable | undefined, from: number, to: number, task: () => Promise<T>): Promise<T> {
  if (node === undefined) return await task()
  if (node.copies === undefined) {
    const change = task()
    const changing = node.changing ??= new Set()
    changing.add(change)
    try { return await change } finally { changing.delete(change) }
  }
  await storesOf(node, from, to)
  return await storingAlone(node, task)
}

/** `task`, which changes the file's length, in its turn with what the mappings of the file are doing; at once where nothing maps it. */
export async function inOrder<T> (node: Mappable | undefined, task: () => Promise<T>): Promise<T> {
  return await afterStores(node, 0, Infinity, async () => node?.mapped === undefined ? await task() : await node.mapped.ordered(task))
}
