// The browser's UDP socket of a connected socket: one that knows its peer is the only one told that nobody listens
// there. `orivon.net` of a browser without `connect` on it says nothing of a closed port.

import type { UdpSocket } from '../../contracts/handles.js'

interface PeerAddress { readonly address: string, readonly port: number }

/**
 * A datagram socket the computer knows the peer of, which alone is told of a closed port: a refusal whose `platformCode`
 * is `ECONNREFUSED`, for a datagram that was sent. A datagram for another address still leaves.
 */
export interface PeerMembers {
  connect: (peer: PeerAddress) => Promise<void>
  disconnect: () => Promise<void>
}

export function peersOf (handle: UdpSocket): PeerMembers | undefined {
  const members = handle as unknown as Partial<PeerMembers>
  return typeof members.connect === 'function' && typeof members.disconnect === 'function' ? members as PeerMembers : undefined
}

/** The one peer a `dgram.Socket`'s browser socket is connected to, and what is heard of it. */
export class Peering {
  #peer: PeerAddress | undefined
  /** What was last asked of the browser: the next is asked after it. */
  #asked: Promise<void> = Promise.resolve()
  #hearing = false
  readonly #refused: () => void

  /** `refused` is called each time the peer's port is found closed. */
  constructor (refused: () => void) {
    this.#refused = refused
  }

  /**
   * Connects the browser's socket, and settles whether the browser did or refused: a socket it refused to connect is
   * connected in the shim alone. `undefined` where the browser has no such call, so that nothing is waited for.
   */
  connect (handle: UdpSocket, peer: PeerAddress): Promise<void> | undefined {
    const members = peersOf(handle)
    if (members === undefined) return undefined
    this.#peer = peer
    this.#hear(handle)
    this.#asked = this.#asked.then(async () => { await members.connect(peer) }).catch(() => {})
    return this.#asked
  }

  disconnect (handle: UdpSocket): void {
    const members = peersOf(handle)
    if (members === undefined) return
    this.#peer = undefined
    this.#asked = this.#asked.then(async () => { await members.disconnect() }).catch(() => {})
  }

  /** The stream has one reader, taken at the first connect and kept until the socket closes. */
  #hear (handle: UdpSocket): void {
    if (this.#hearing || handle.refusals.locked) return
    this.#hearing = true
    const reader = handle.refusals.getReader()
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        const { address, port, platformCode } = value as typeof value & { readonly platformCode?: string }
        if (platformCode === 'ECONNREFUSED' && address === this.#peer?.address && port === this.#peer.port) this.#refused()
      }
    })().catch(() => {})
  }
}
