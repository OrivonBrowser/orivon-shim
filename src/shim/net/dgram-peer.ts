// The browser's UDP socket of a connected socket: one that knows its peer is the only one told that nobody listens
// there. `orivon.net` of a browser without `connect` on it says nothing of a closed port.

import type { UdpSocket } from '../../contracts/handles.js'
import { retryLimited } from '../limit-retry.js'

/** How long one call of the browser's holds what is sent after it: past it, the datagrams go without its answer. */
const ANSWER_MS = 1000

async function answered (call: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([call, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new Error('unanswered')) }, ANSWER_MS) })])
  } finally {
    clearTimeout(timer)
  }
}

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

/**
 * The one peer a `dgram.Socket`'s browser socket is connected to, what is heard of it, and the order of the browser's
 * `connect` and `disconnect` among the socket's sends.
 */
export class Peering {
  #peer: PeerAddress | undefined
  /** The calls of the browser's and the sends behind them that are not done. */
  #pending: Promise<void> | undefined
  #hearing = false
  #over = false
  readonly #refused: () => void

  /** `refused` is called each time the peer's port is found closed. */
  constructor (refused: () => void) {
    this.#refused = refused
  }

  /** Settles once what was asked and sent so far is done; `undefined` where nothing waits. */
  get pending (): Promise<void> | undefined { return this.#pending }

  /** A socket whose `connect` the browser refuses is connected in the shim alone. */
  connect (handle: UdpSocket, peer: PeerAddress): void {
    const members = peersOf(handle)
    if (members === undefined) return
    this.#peer = peer
    this.#hear(handle)
    this.after(async () => { await answered(members.connect(peer)) })
  }

  disconnect (handle: UdpSocket): void {
    const members = peersOf(handle)
    if (members === undefined) return
    this.#peer = undefined
    // Refused for the call budget, it is asked again: a socket left connected would hear nobody else.
    this.after(async () => { await retryLimited(async () => { if (!this.#over) await answered(members.disconnect()) }) })
  }

  /** Runs `step` after what waits, and at once where nothing does. */
  after (step: () => void | Promise<void>): void {
    const last = this.#pending
    if (last === undefined) {
      const running = step()
      if (running !== undefined) this.#hold(running)
      return
    }
    this.#hold(last.then(step))
  }

  /** The socket is closing: a refused `disconnect` is not asked again. */
  close (): void {
    this.#over = true
  }

  #hold (step: Promise<void>): void {
    const pending = step.catch(() => {}).then(() => { if (this.#pending === pending) this.#pending = undefined })
    this.#pending = pending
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
