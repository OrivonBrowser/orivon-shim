// Where a cluster worker's `net.Server#listen` is answered. `net/` owns this registry and imports nothing of
// `cluster/`: the cluster module registers a function while a worker is set up, and a listen asks for it at call time.
// The function returns a listening handle in place of the one `orivon.net.listen` would give, so the server accepts
// from it exactly as it does from its own.

import type { TcpServer } from '../../contracts/handles.js'

/** The server that asked, as far as the function needs it: when it starts listening, the worker tells the primary. */
export interface SharedListenOwner {
  once (event: 'listening', listener: () => void): unknown
  /** Closes the server; the callback runs once it has closed. */
  close (callback?: () => void): unknown
}

export interface SharedListenRequest {
  readonly port: number
  readonly host: string | undefined
  readonly server: SharedListenOwner
}

export type SharedListen = (request: SharedListenRequest) => Promise<TcpServer>

let registered: SharedListen | undefined

export function setClusterListen (listen: SharedListen | undefined): void { registered = listen }

export function clusterListen (): SharedListen | undefined { return registered }
