// The shim's own `stream` (polyfills/stream.ts: readable-stream 4 with Node 24's additions), the one a page build gives
// every shim module, for a test that must build streams of the same implementation a shim module uses, or compare it with
// node:stream. Typed as Node's own module, which it stands in for, with the members @types/node leaves off it.

import stream from '../../polyfills/stream.js'

export type StreamModule = typeof import('node:stream') & {
  compose: (...streams: unknown[]) => import('node:stream').Duplex
  destroy: (stream: unknown, error?: Error | null) => void
  isDestroyed: (stream: unknown) => boolean
  isDisturbed: (stream: unknown) => boolean
}

export const pageStream: StreamModule = stream
