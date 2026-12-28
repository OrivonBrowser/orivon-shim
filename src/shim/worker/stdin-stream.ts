// A child's side of its stdin pipe (stdin-pipe.ts): `process.stdin` as a stream that takes from the pipe only when it
// is read, so what nothing has asked for stays there for a synchronous read, and the pipe published for those.

import { Buffer } from 'buffer'
import { Readable } from 'stream'
import type { Liveness } from './liveness.js'
import { PIPE_BYTES, PipeReader, STDIN_PIPE, type PublishedStdin } from './stdin-pipe.js'

export function publishStdin (scope: object, buffer: SharedArrayBuffer, stream: boolean, liveness: Liveness): void {
  const hold = (): (() => void) => {
    liveness.ref()
    return () => { liveness.unref() }
  }
  ;(scope as Record<symbol, PublishedStdin>)[STDIN_PIPE] = { buffer, stream, hold }
}

/** `process.stdin` fed by messages: the parent is told of what it sent once the stream has room for more. */
export function messageStdin (ack: (bytes: number) => void): { readonly stream: Readable, feed: (data: Uint8Array | null) => void } {
  let owed = 0
  const settle = (): void => {
    if (owed === 0) return
    const bytes = owed
    owed = 0
    ack(bytes)
  }
  const stream = new Readable({ read: settle })
  stream.on('close', settle)
  return {
    stream,
    feed (data) {
      if (data === null) { stream.push(null); return }
      owed += data.length
      // A destroyed stream takes nothing: what it is sent is dropped, and nobody waits for it.
      if (stream.destroyed || stream.push(Buffer.from(data))) settle()
    }
  }
}

/** Node holds the process while it reads its input, and lets it go when the stream is paused or has ended. */
export function pipeStdin (buffer: SharedArrayBuffer, liveness: Liveness): Readable {
  const pipe = new PipeReader(buffer)
  let waiting = false
  let held = false
  const hold = (wanted: boolean): void => {
    if (wanted === held) return
    held = wanted
    if (wanted) liveness.ref()
    else liveness.unref()
  }
  const pump = (): void => {
    const seen = pipe.sequence
    const bytes = pipe.readNow(PIPE_BYTES)
    if (bytes === undefined) {
      waiting = true
      hold(!stream.isPaused())
      void pipe.changed(seen).then(pump)
      return
    }
    waiting = false
    hold(false)
    stream.push(bytes.length === 0 ? null : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length))
  }
  const stream = new Readable({
    highWaterMark: PIPE_BYTES,
    read () { if (!waiting) pump() }
  })
  stream.on('pause', () => { hold(false) })
  stream.on('resume', () => { hold(waiting) })
  return stream
}
