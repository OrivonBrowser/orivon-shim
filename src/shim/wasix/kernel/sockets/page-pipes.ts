// A pipe whose other end is behind a MessagePort: the page's server, or another family the server handed the port to. The
// writing side posts the bytes as `Uint8Array` messages, null for the end. The reading side answers on the same port: the
// number of bytes it has taken, or false once nobody reads. The writer holds its program at `WINDOW` bytes not taken.

import { arrived } from '../../../fs/outside.js'
import type { Conduit } from '../waiting/conduit.js'

const PIECE = 64 * 1024
/** What a writer of the family may have posted and not heard taken. */
export const WINDOW = 1024 * 1024
/** What may wait for room in one pipe, and in all of a family's: a server can post a whole clipboard at once. */
const MOST_QUEUED = 16 * 1024 * 1024
export const MOST_QUEUED_ALL = 64 * 1024 * 1024

/** The bytes a family holds for pipes written from the other side of a port. */
export interface Queued { bytes: number }

/**
 * The other side writes: what arrives on `port` goes into `conduit`. `done` gives up this end of the pipe, which ends it
 * where no program has the same end open. Answers what stops it.
 */
export function pipeFromPort (port: MessagePort, conduit: Conduit, done: () => void, all: Queued = { bytes: 0 }): () => void {
  let queued: Uint8Array[] = []
  let bytes = 0
  let ended = false
  let over = false
  // A put tells of the change at once, which comes back here.
  let flushing = false
  const hold = (change: number): void => {
    bytes += change
    all.bytes += change
  }
  const stop = (): void => {
    if (over) return
    over = true
    stopWatching()
    hold(-bytes)
    queued = []
    port.onmessage = null
    // A writer that waits for room has to learn that none will come.
    if (!ended) port.postMessage(false)
    port.close()
    done()
  }
  const flush = (): void => {
    if (flushing || over) return
    flushing = true
    drain()
    flushing = false
    if (conduit.broken || (ended && queued.length === 0)) stop()
  }
  const drain = (): void => {
    while (queued.length > 0 && !conduit.broken) {
      const next = queued[0] as Uint8Array
      const took = conduit.put(next)
      hold(-took)
      if (took > 0) port.postMessage(took)
      if (took < next.length) { queued[0] = next.subarray(took); return }
      queued.shift()
    }
  }
  const stopWatching = conduit.onChange(flush)
  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    arrived()
    if (data === null) ended = true
    else if (data instanceof Uint8Array && bytes + data.length <= MOST_QUEUED && all.bytes + data.length <= MOST_QUEUED_ALL) {
      queued.push(data)
      hold(data.length)
    } else {
      console.warn('orivon WASIX host: a pipe from the page\'s server was closed: it sent what is no bytes, or more than is read')
      port.postMessage(false)
      hold(-bytes)
      queued = []
      ended = true
    }
    flush()
  }
  // A server that lets go of the port says no more than that.
  port.addEventListener('close', () => { ended = true; flush() })
  return stop
}

/** The other side reads: what is written into `conduit` goes to `port`. `done` gives up this end. Answers what stops it. */
export function pipeToPort (conduit: Conduit, port: MessagePort, done: () => void): () => void {
  let over = false
  let flushing = false
  let untaken = 0
  const stop = (): void => {
    if (over) return
    over = true
    stopWatching()
    port.onmessage = null
    port.postMessage(null)
    port.close()
    done()
  }
  const flush = (): void => {
    if (flushing || over) return
    flushing = true
    while (!conduit.broken && conduit.bytes > 0 && untaken < WINDOW) {
      const taken = conduit.take(PIECE)
      taken?.attached?.drop()
      if (taken === undefined || taken.data.length === 0) break
      const copy = taken.data.slice()
      untaken += copy.length
      port.postMessage(copy, [copy.buffer])
    }
    flushing = false
    if (conduit.broken || (conduit.ended && conduit.bytes === 0)) stop()
  }
  const stopWatching = conduit.onChange(flush)
  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    arrived()
    if (data === false) stop()
    else if (typeof data === 'number' && data > 0) untaken = Math.max(0, untaken - data)
    flush()
  }
  port.addEventListener('close', stop)
  queueMicrotask(flush)
  return stop
}
