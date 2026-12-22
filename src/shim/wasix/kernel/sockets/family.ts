// What the sockets of one family share: the ports it holds, the listeners and UDP sockets that a program of the family
// reaches without leaving the kernel, and the names it resolved. Nothing outside the family can tell a joined
// connection from a real one, since no other program sees either end, so talking to itself needs no permission.

import { ResolvedNames, type SocketNet, isUnspecified } from '../../../wasi-p2/addresses.js'
import type { IpAddress } from '../../../wasi-p2/addresses.js'
import { Budget, budgetOf } from '../budget.js'
import type { Kernel } from '../types.js'
import { type Endpoint, familyOf, isHere, sameAddress } from './address.js'
import { fail } from './errnos.js'

export type Protocol = 'tcp' | 'udp'

/** A port a socket of the family holds. */
export interface Held {
  readonly protocol: Protocol
  readonly local: Endpoint
  readonly owner: object
  readonly reusePort: boolean
}

/** A TCP listener, or a bound UDP socket, that the family's own programs can reach. */
export interface Target extends Held {
  /** Whether it takes a connection or a datagram to this address. */
  readonly onlyV6: boolean
}

const EPHEMERAL_FIRST = 49_152
const EPHEMERAL_COUNT = 16_384

export class FamilyNet {
  readonly names = new ResolvedNames()
  readonly #held = new Set<Held>()
  readonly #targets = new Set<Target>()
  #next = EPHEMERAL_FIRST + Math.floor(Math.random() * EPHEMERAL_COUNT)

  /** Bytes written to sockets that are closed and still going out. */
  readonly #lingering = new Set<Promise<void>>()

  constructor (readonly net: SocketNet | undefined, readonly budget: Budget = new Budget()) {}

  linger (sending: Promise<void>): void {
    this.#lingering.add(sending)
    void sending.catch(() => {}).then(() => { this.#lingering.delete(sending) })
  }

  /** Settles once what closed sockets still held has gone, or been given up. */
  async flushed (): Promise<void> {
    while (this.#lingering.size > 0) await Promise.allSettled([...this.#lingering])
  }

  /** orivon.net, or ENETUNREACH where the site has none. */
  need (): SocketNet {
    return this.net ?? fail('NETUNREACH')
  }

  /** Records the port; two sockets hold one only where both ask to share it. */
  hold (held: Held): () => void {
    for (const other of this.#held) {
      if (other.protocol !== held.protocol || other.local.port !== held.local.port || other.owner === held.owner) continue
      if (!overlaps(other.local.address, held.local.address) || (other.reusePort && held.reusePort)) continue
      fail('ADDRINUSE')
    }
    this.#held.add(held)
    return () => { this.#held.delete(held) }
  }

  /** A free port number for a socket the outside never sees. */
  virtualPort (protocol: Protocol): number {
    for (let tries = 0; tries < EPHEMERAL_COUNT; tries++) {
      const port = this.#next
      this.#next = EPHEMERAL_FIRST + ((port - EPHEMERAL_FIRST + 1) % EPHEMERAL_COUNT)
      if (![...this.#held].some((held) => held.protocol === protocol && held.local.port === port)) return port
    }
    return fail('ADDRINUSE')
  }

  offer (target: Target): () => void {
    this.#targets.add(target)
    return () => { this.#targets.delete(target) }
  }

  /** The family's own socket a connection or a datagram to `to` reaches, sharers taking turns. */
  find<T extends Target> (protocol: Protocol, to: Endpoint): T | undefined {
    if (!isHere(to.address)) return undefined
    const family = familyOf(to.address)
    const matches = [...this.#targets].filter((target) => {
      if (target.protocol !== protocol || target.local.port !== to.port) return false
      const own = familyOf(target.local.address)
      if (own === family) return isUnspecified(target.local.address) || isUnspecified(to.address) || sameAddress(target.local.address, to.address)
      return own === 6 && !target.onlyV6 && isUnspecified(target.local.address)
    }) as T[]
    const first = matches[0]
    if (first !== undefined && matches.length > 1) {
      this.#targets.delete(first)
      this.#targets.add(first)
    }
    return first
  }
}

function overlaps (a: IpAddress, b: IpAddress): boolean {
  return a.tag !== b.tag || isUnspecified(a) || isUnspecified(b) || sameAddress(a, b)
}

const families = new WeakMap<Kernel, FamilyNet>()

export function familyNet (kernel: Kernel): FamilyNet {
  let net = families.get(kernel)
  if (net === undefined) {
    net = new FamilyNet(kernel.options.net, budgetOf(kernel))
    families.set(kernel, net)
  }
  return net
}
