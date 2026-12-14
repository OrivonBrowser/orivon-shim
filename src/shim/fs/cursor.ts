// The local cursor of an open file: the position Node's `position: null` means, which `orivon.fs` deliberately does not keep
// (handles.ts's own FileHandle doc comment). handle.ts says why it is rebuilt there, one layer up, and what its contract is.

/** Node's own append-mode flag spellings -- the only ones that start the local cursor anywhere but 0. */
const APPEND_FLAGS = new Set(['a', 'ax', 'a+', 'ax+', 'as', 'as+'])

export class LocalCursor {
  private position: number
  constructor (start: number) { this.position = start }

  async run (requested: number | null | undefined, op: (position: number) => Promise<number>): Promise<number> {
    const usesCursor = requested === null || requested === undefined || requested === -1
    const position = usesCursor ? this.position : requested
    const bytes = await op(position)
    if (usesCursor) this.position += bytes
    return bytes
  }
}

export function isAppendFlag (flags: string): boolean { return APPEND_FLAGS.has(flags) }

export class SyncLocalCursor {
  private position: number
  constructor (start: number) { this.position = start }

  /** LocalCursor.run, without the await: `op` already returns its byte count, not a Promise of one. */
  run (requested: number | null | undefined, op: (position: number) => number): number {
    const usesCursor = requested === null || requested === undefined || requested === -1
    const position = usesCursor ? this.position : requested
    const bytes = op(position)
    if (usesCursor) this.position += bytes
    return bytes
  }
}
