// Whose bytes a stream holds, where they are a server's: the `http` client marks each message it answers with, and
// `electron`'s `protocol` reads the mark when a handler gives such a stream back (`src/shim-electron/answer-source.ts`).
// A leaf both read: it imports nothing.

const STREAM_SITE = Symbol.for('orivon.shim.otherSite')
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i

type Piping = { pipe?: (to: object, options?: unknown) => unknown, [STREAM_SITE]?: string }

/**
 * Marks a stream, and each one it is piped into, as holding what the server at `address` answered. A server on loopback
 * is taken for the app's own, and an address that is none marks nothing. `server`: the host that was dialled, where a
 * `Host` header may have put another name in the address; both are then to be on loopback.
 */
export function markStreamSite (stream: object, address: string, server?: string): void {
  const marked = stream as Piping
  let host: string
  try { host = new URL(address).hostname } catch { return }
  if (marked[STREAM_SITE] !== undefined || (LOOPBACK.test(host) && LOOPBACK.test(server ?? host))) return
  marked[STREAM_SITE] = address
  const { pipe } = marked
  if (typeof pipe !== 'function') return
  // orivon:locked-global -- a stream an app is handed, never a page global; assigned as the app could assign it
  marked.pipe = function (this: object, to: object, options?: unknown): unknown {
    markStreamSite(to, address, server)
    return pipe.call(this, to, options)
  }
}

export const streamSiteOf = (stream: object): string | undefined => (stream as Piping)[STREAM_SITE]
