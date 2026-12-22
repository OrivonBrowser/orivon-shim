// What fd 0, 1 and 2 are connected to. The embedder passes its own: a
// child process's pipes, or by default the page console.

/** Resolves with at most `max` bytes; an empty array is end of input. */
export interface StdinSource {
  read (max: number): Promise<Uint8Array>
}

/** Awaited before fd_write returns, so a slow consumer pauses the program. */
export type Sink = (bytes: Uint8Array) => void | Promise<void>

export const EMPTY_STDIN: StdinSource = { read: async () => new Uint8Array(0) }

/** A source that can be asked what is waiting without taking it, which poll_oneoff needs. */
export interface PeekableStdin extends StdinSource {
  /** The next bytes (empty at the end of input), left for the next read. */
  peek (): Promise<Uint8Array>
}

/** How much a peek takes from the source at once. */
const PEEK_MAX = 65_536

export function peekableStdin (source: StdinSource): PeekableStdin {
  let held: Promise<Uint8Array> | undefined
  const peek = async (): Promise<Uint8Array> => {
    held ??= source.read(PEEK_MAX).catch((error: unknown) => { held = undefined; throw error })
    return await held
  }
  return {
    peek,
    read: async (max) => {
      if (held === undefined) return await source.read(max)
      const data = await peek()
      held = data.length > max ? Promise.resolve(data.subarray(max)) : undefined
      return data.subarray(0, max)
    }
  }
}

export interface LineSink {
  readonly sink: Sink
  /** Emits a final line with no newline, when the program ends mid-line. */
  flush (): void
}

/** Buffers until a newline so one `printf` does not become several console entries. */
export function lineSink (emit: (line: string) => void): LineSink {
  const decoder = new TextDecoder()
  let pending = ''
  return {
    sink: (bytes) => {
      pending += decoder.decode(bytes, { stream: true })
      let newline = pending.indexOf('\n')
      while (newline !== -1) {
        emit(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        newline = pending.indexOf('\n')
      }
    },
    flush: () => {
      pending += decoder.decode()
      if (pending.length > 0) emit(pending)
      pending = ''
    }
  }
}
