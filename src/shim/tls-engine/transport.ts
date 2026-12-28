// What a TLS connection runs over: the two directions of ciphertext. Either an `orivon.net` socket handle (a
// connection the shim dialled or accepted) or any Node duplex stream (`tls.connect({ socket })`, STARTTLS).

import type { TcpSocket } from '../../contracts/handles.js'
import { holdHandle } from '../net/handle-ref.js'
import { toBytes } from '../stream-bytes.js'
import { isOrivonError, toNodeError } from '../node-errors.js'

/** A handle's own failure as the error Node's socket would raise for it. */
function nodeFailure (error: unknown, syscall: 'read' | 'write'): Error {
  return isOrivonError(error) ? toNodeError(error, { syscall }) : error as Error
}

export interface TransportSink {
  data: (bytes: Uint8Array) => void
  /** The peer ended its side. */
  end: () => void
  error: (error: Error) => void
}

export interface Transport {
  start: (sink: TransportSink) => void
  /** Stops and restarts delivery, for a reader that is not keeping up. */
  pause: () => void
  resume: () => void
  write: (bytes: Uint8Array) => Promise<void>
  /** Sends this side's end. */
  end: () => Promise<void>
  /** Closes the connection; with an error, resets it. */
  destroy: (error?: Error) => Promise<void>
  /** Cuts the connection with an RST (`TcpSocket.reset`), where its handle has it. */
  readonly reset?: () => Promise<void>
  /** `ref()` (`true`) or `unref()` (`false`) of what the connection runs over. */
  hold: (held: boolean) => void
  readonly addresses: { remoteAddress?: string, remotePort?: number, localAddress?: string, localPort?: number }
  setNoDelay: (noDelay?: boolean) => Promise<void>
  setKeepAlive: (enable?: boolean, initialDelay?: number) => Promise<void>
}

export function handleTransport (handle: TcpSocket): Transport {
  const writer = handle.writable.getWriter()
  const reader = handle.readable.getReader()
  let paused = false
  let wake: (() => void) | undefined
  handle.closed.catch(() => {})
  return {
    start (sink) {
      void (async () => {
        try {
          for (;;) {
            if (paused) await new Promise<void>((resolve) => { wake = resolve })
            const { done, value } = await reader.read()
            if (done) { sink.end(); return }
            sink.data(value)
          }
        } catch (error) {
          sink.error(nodeFailure(error, 'read'))
        }
      })()
    },
    pause () { paused = true },
    resume () {
      paused = false
      wake?.()
      wake = undefined
    },
    async write (bytes) { await writer.write(bytes).catch((error: unknown) => { throw nodeFailure(error, 'write') }) },
    async end () { await writer.close() },
    async destroy (error) {
      // Not awaited: an abort waits for the write in flight, which a peer that stopped reading never lets finish.
      if (error !== undefined) writer.abort(error).catch(() => {})
      await handle.close()
    },
    ...(typeof handle.reset === 'function' ? { reset: async () => { await handle.reset?.() } } : {}),
    hold (held) { holdHandle(handle, held) },
    addresses: handle,
    setNoDelay: async (noDelay) => { await handle.setNoDelay(noDelay ?? true) },
    setKeepAlive: async (enable, delay) => { await handle.setKeepAlive(enable ?? false, delay) }
  }
}

/** The members of a Node duplex a TLS connection uses; a net.Socket also has the rest. */
export interface DuplexLike {
  on: (event: string, listener: (...args: any[]) => void) => unknown
  pause: () => unknown
  resume: () => unknown
  write: (chunk: Uint8Array, callback: (error?: Error | null) => void) => unknown
  end: (callback?: () => void) => unknown
  destroy: (error?: Error) => unknown
  readonly destroyed?: boolean
  readonly readableEnded?: boolean
  readonly remoteAddress?: string
  readonly remotePort?: number
  readonly localAddress?: string
  readonly localPort?: number
  ref?: () => unknown
  unref?: () => unknown
  setNoDelay?: (noDelay?: boolean) => unknown
  setKeepAlive?: (enable?: boolean, initialDelay?: number) => unknown
}

export function streamTransport (stream: DuplexLike): Transport {
  let released = false
  return {
    // A stream nobody released is left alone: its own `unref()` before TLS stands.
    hold (held) {
      if (held !== released) return
      released = !held
      if (held) stream.ref?.()
      else stream.unref?.()
    },
    start (sink) {
      let ended = false
      const end = (): void => { if (!ended) { ended = true; sink.end() } }
      stream.on('data', (chunk: unknown) => { sink.data(toBytes(chunk)) })
      stream.on('end', end)
      stream.on('error', (error: Error) => { sink.error(error) })
      stream.on('close', end)
      if (stream.readableEnded === true || stream.destroyed === true) end()
      stream.resume()
    },
    pause () { stream.pause() },
    resume () { stream.resume() },
    async write (bytes) {
      await new Promise<void>((resolve, reject) => {
        stream.write(bytes, (error) => { if (error === undefined || error === null) resolve(); else reject(error) })
      })
    },
    async end () { await new Promise<void>((resolve) => { stream.end(resolve) }) },
    async destroy (error) { stream.destroy(error) },
    addresses: stream,
    setNoDelay: async (noDelay) => { stream.setNoDelay?.(noDelay) },
    setKeepAlive: async (enable, delay) => { stream.setKeepAlive?.(enable, delay) }
  }
}
