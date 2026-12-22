// The local cursor of an open file: the position Node's `position: null` means, which `orivon.fs` deliberately does not keep
// (handles.ts's own FileHandle doc comment). handle.ts says why it is rebuilt there, one layer up, and what its contract is.

/** Node's own append-mode flag spellings -- the only ones that start the local cursor anywhere but 0. */
const APPEND_FLAGS = new Set(['a', 'ax', 'a+', 'ax+', 'as', 'as+'])

/** One per open file, shared by the callback and the synchronous family, so a call of either moves it. */
export class LocalCursor {
  private position: number
  /** Bytes of writes at the cursor that have not answered yet. */
  private writing = 0
  constructor (start: number) { this.position = start }

  async run (requested: number | null | undefined, op: (position: number) => Promise<number>, writes = 0): Promise<number> {
    const usesCursor = requested === null || requested === undefined || requested === -1
    const position = usesCursor ? this.position : requested
    const reserved = usesCursor ? writes : 0
    this.writing += reserved
    try {
      const bytes = await op(position)
      if (usesCursor) this.position += bytes
      return bytes
    } finally {
      this.writing -= reserved
    }
  }

  /**
   * `run`, without the await: `op` already returns its byte count, not a Promise of one. It goes after the writes still
   * on their way, so `writeSync` behind an unanswered `write` does not land on its bytes.
   */
  runSync (requested: number | null | undefined, op: (position: number) => number): number {
    const usesCursor = requested === null || requested === undefined || requested === -1
    const position = usesCursor ? this.position + this.writing : requested
    const bytes = op(position)
    if (usesCursor) this.position += bytes
    return bytes
  }
}

export function isAppendFlag (flags: string): boolean { return APPEND_FLAGS.has(flags) }
