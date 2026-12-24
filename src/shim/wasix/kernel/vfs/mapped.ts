// A file that is mapped into the arena: what every read and write of it goes through, so that a change through memory
// and one through a call are each seen by the other at once (kernel/shared/files.ts keeps the bytes).

export interface Mapped {
  /** The bytes of a read of a file `size` long, or undefined where the mapping does not hold them. */
  read (offset: number, max: number, size: number): Uint8Array | undefined
  /** A write stored these bytes. */
  wrote (offset: number, data: Uint8Array): void
  /** The file was made `length` long. */
  resized (length: number): void
  /** Where the mapped bytes end: a write from there on touches none of them. */
  readonly end: number
  /** Runs `task` after the write-backs and the changes of length already under way. */
  ordered<T> (task: () => Promise<T>): Promise<T>
}

/** What the open files of one file share. */
export interface Mappable { mapped?: Mapped | undefined }

/** `task` in its turn with what a mapping of the file is doing; at once where nothing maps it. */
export async function inOrder<T> (mapped: Mapped | undefined, task: () => Promise<T>): Promise<T> {
  return mapped === undefined ? await task() : await mapped.ordered(task)
}
