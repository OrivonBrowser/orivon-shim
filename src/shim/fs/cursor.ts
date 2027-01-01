// The local cursor of an open file: the position Node's `position: null` means, which `orivon.fs` deliberately does not keep
// (handles.ts's own FileHandle doc comment). handle.ts says why it is rebuilt there, one layer up, and what its contract is.
//
// Calls at the cursor run one after another, in the order they were made, as they end on a disk: a write claims its bytes
// when it is made, and a read waits for the calls before it. A write made behind a read that has not answered claims its
// bytes when it runs, since the read may move the cursor by less than it asked for.

import { EMPTIED_APPEND } from './flags.js'

/** Node's own append-mode flag spellings, and the shim's for an append to a file emptied first: the only ones that write at the end of the file. */
const APPEND_FLAGS = new Set(['a', 'ax', 'a+', 'ax+', 'as', 'as+', EMPTIED_APPEND, `${EMPTIED_APPEND}+`])

/** What a write at the cursor moved: its byte count, with the file's size after it where the caller read that (`a+`, whose reads continue from the end). */
export type Moved = number | { readonly bytes: number, readonly end: number }

const bytesOf = (moved: Moved): number => typeof moved === 'number' ? moved : moved.bytes

const atCursor = (requested: number | null | undefined): boolean => requested === null || requested === undefined || requested === -1

const settled = (): void => {}

/** One per open file, shared by the callback and the synchronous family, so a call of either moves it. */
export class LocalCursor {
  private position: number
  /** Where the next write at the cursor goes, for a file opened to append: its own, since `a+` reads from the start. */
  private end: number
  /** Bytes of appends that have not answered yet. */
  private appending = 0
  private reading = 0
  /** Settles when the last call at the cursor has. */
  private last: Promise<void> | undefined

  constructor (start: number, private readonly appends = false, end = start) {
    this.position = start
    this.end = end
  }

  /** `op` at `requested`, or at the cursor; `writes` is the byte count of a write, and absent for a read. */
  async run (requested: number | null | undefined, op: (position: number) => Promise<Moved>, writes?: number): Promise<number> {
    if (!atCursor(requested)) return bytesOf(await op(requested as number))
    if (writes === undefined) return await this.runRead(op)
    return await this.runWrite(op, writes)
  }

  private async queue<T> (task: () => Promise<T>): Promise<T> {
    const run = this.last === undefined ? task() : this.last.then(task)
    const done: Promise<void> = run.then(settled, settled).then(() => { if (this.last === done) this.last = undefined })
    this.last = done
    return await run
  }

  private async runRead (op: (position: number) => Promise<Moved>): Promise<number> {
    this.reading += 1
    try {
      return await this.queue(async () => {
        const bytes = bytesOf(await op(this.position))
        this.position += bytes
        return bytes
      })
    } finally {
      this.reading -= 1
    }
  }

  private async runWrite (op: (position: number) => Promise<Moved>, writes: number): Promise<number> {
    if (this.appends) {
      this.appending += writes
      try {
        return await this.queue(async () => this.appended(await op(this.end)))
      } finally {
        this.appending -= writes
      }
    }
    let claimed = this.reading === 0 ? this.claim(writes) : undefined
    return await this.queue(async () => {
      const at = claimed ??= this.claim(writes)
      let bytes = 0
      try {
        bytes = bytesOf(await op(at))
        return bytes
      } finally {
        // A short or failed write gives its bytes back, unless a later call has already claimed past them.
        if (this.position === at + writes) this.position = at + bytes
      }
    })
  }

  private claim (writes: number): number {
    const at = this.position
    this.position += writes
    return at
  }

  private appended (moved: Moved): number {
    const bytes = bytesOf(moved)
    this.end = typeof moved === 'number' ? this.end + bytes : moved.end
    this.position = this.end
    return bytes
  }

  /**
   * `run`, without the await: `op` already returns, not a Promise. It goes after the writes still on their way, so
   * `writeSync` behind an unanswered `write` does not land on its bytes.
   */
  runSync (requested: number | null | undefined, op: (position: number) => Moved, writes?: number): number {
    if (!atCursor(requested)) return bytesOf(op(requested as number))
    if (writes !== undefined && this.appends) return this.appended(op(this.end + this.appending))
    const bytes = bytesOf(op(this.position))
    this.position += bytes
    return bytes
  }
}

export function isAppendFlag (flags: string): boolean { return APPEND_FLAGS.has(flags) }
