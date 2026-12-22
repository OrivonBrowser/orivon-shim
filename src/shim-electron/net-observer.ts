// What the shim's Node layer tells of each request and socket it makes, for `net-log.ts`. The layer is another bundle
// than this folder may import, so they meet on a global: `src/shim/http/client.ts` and `src/shim/net/socket.ts` call
// `globalThis[NET_OBSERVER]` where one is set.

export const NET_OBSERVER = Symbol.for('orivon.net.observer')

export type HeaderPairs = ReadonlyArray<readonly [string, string]>

export interface RequestSeen {
  sent: (method: string, url: string, headers: HeaderPairs) => void
  answered: (status: number, statusText: string, httpVersion: string, headers: HeaderPairs) => void
  body: (bytes: Uint8Array) => void
  /** The first call counts; `error` where the request failed. */
  done: (error?: unknown) => void
}

export interface SocketSeen {
  connected: () => void
  closed: (error: unknown, received: number, sent: number) => void
}

export interface NetObserver {
  request: () => RequestSeen
  socket: (host: string, port: number) => SocketSeen
}

export const netObserver = (global: object): NetObserver | undefined => (global as { [NET_OBSERVER]?: NetObserver })[NET_OBSERVER]
