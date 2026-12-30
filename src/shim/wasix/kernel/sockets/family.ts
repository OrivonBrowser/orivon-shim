// What the sockets of one family share: the ports it holds, the listeners and UDP sockets that a program of the family
// reaches without leaving the kernel, and the names it resolved. Nothing outside the family can tell a joined
// connection from a real one, since no other program sees either end, so talking to itself needs no permission.

import { ResolvedNames, type SocketNet, isLoopback, isUnspecified, parseAddress } from '../../../wasi-p2/addresses.js'
import type { IpAddress } from '../../../wasi-p2/addresses.js'
import { Budget, budgetOf } from '../budget.js'
import type { Kernel } from '../types.js'
import { type Endpoint, familyOf, isHere, sameAddress, unmapped } from './address.js'
import { serveNames } from '../dns/server.js'
import { fail } from './errnos.js'
import { OutsidePorts } from './outside.js'
import { patientNet } from './patient-net.js'
import { type NetNews, NetTold } from './server-news.js'

export type Protocol = 'tcp' | 'udp'

/** A port a socket of the family holds. */
export interface Held {
  readonly protocol: Protocol
  readonly local: Endpoint
  readonly owner: object
  readonly reusePort: boolean
  /** An IPv6 socket that takes no IPv4: it holds no port against one. */
  readonly onlyV6?: boolean
  /** Bound to `::` for both families where the site was given the loopback alone: it says `::1`, and 127.0.0.1 is its as well. */
  readonly bothLoopbacks?: boolean
  /** A TCP socket with SO_REUSEADDR that is not listening, which another such may share its port with. */
  readonly shares?: () => boolean
}

/** A TCP listener, or a bound UDP socket, that the family's own programs can reach. */
export interface Target extends Held {
  /** Whether it takes a connection or a datagram to this address. */
  readonly onlyV6: boolean
  /** The kernel's own, reached only where no socket of the family takes the address. */
  readonly fallback?: boolean
}

const EPHEMERAL_FIRST = 49_152
const EPHEMERAL_COUNT = 16_384

export class FamilyNet {
  readonly names = new ResolvedNames()
  readonly outside = new OutsidePorts()
  readonly #held = new Set<Held>()
  readonly #targets = new Set<Target>()
  #next = EPHEMERAL_FIRST + Math.floor(Math.random() * EPHEMERAL_COUNT)

  /** Bytes written to sockets that are closed and still going out. */
  readonly #lingering = new Set<Promise<void>>()

  readonly net: SocketNet | undefined

  readonly told: NetTold

  constructor (net: SocketNet | undefined, readonly budget: Budget = new Budget(), hears?: (news: NetNews) => void) {
    this.told = new NetTold(hears)
    this.net = net === undefined ? undefined : patientNet(net)
  }

  readonly #toldOfOwnReach = new Set<number>()

  /** A server with no listener outside still listens to Linux's eye: the developer is told who reaches it, once for each port. */
  tellOfOwnReach (port: number): void {
    if (this.#toldOfOwnReach.has(port)) return
    this.#toldOfOwnReach.add(port)
    console.warn(`orivon WASIX host: the server on port ${port} may not listen outside (no grant, or a system proxy that may not be bypassed), so only the programs of this family reach it`)
  }

  readonly #toldOfWiderReach = new Set<number>()

  /**
   * A browser that cannot bind one address of the computer opens the loopback or every interface, so a server a program
   * keeps off the other networks is reached over all of them: said once for each port, and only where that happened.
   */
  tellOfWiderReach (asked: IpAddress, port: number, got: string): void {
    const given = parseAddress(got)
    if (isLoopback(unmapped(asked)) || isUnspecified(unmapped(asked)) || this.#toldOfWiderReach.has(port)) return
    if (given === undefined || isLoopback(given) || sameAddress(unmapped(given), unmapped(asked))) return
    this.#toldOfWiderReach.add(port)
    console.warn(`orivon WASIX host: port ${port} was bound to one address and is open on every address of this computer`)
  }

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
      if (!overlaps(other, held) || (other.reusePort && held.reusePort) || (other.shares?.() === true && held.shares?.() === true)) continue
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

  /** Whether a socket of the family, `except` aside, holds the port `to` names on this computer, listening there or not. */
  holds (protocol: Protocol, to: Endpoint, except?: object): boolean {
    return isHere(to.address) && [...this.#held].some((held) => held.owner !== except && held.protocol === protocol && held.local.port === to.port && overlaps(held, { ...held, local: to, onlyV6: false }))
  }

  /** Every socket of the family on the port, for what goes to a group or to everybody on a network. */
  all<T extends Target> (protocol: Protocol, port: number): T[] {
    return [...this.#targets].filter((target) => target.protocol === protocol && target.local.port === port && target.fallback !== true) as T[]
  }

  offer (target: Target): () => void {
    this.#targets.add(target)
    return () => { this.#targets.delete(target) }
  }

  /** The family's own socket a connection or a datagram to `to` reaches, sharers taking turns. */
  find<T extends Target> (protocol: Protocol, to: Endpoint): T | undefined {
    if (!isHere(to.address)) return undefined
    const address = unmapped(to.address)
    const family = familyOf(address)
    const matches = [...this.#targets].filter((target) => {
      if (target.protocol !== protocol || target.local.port !== to.port) return false
      const at = unmapped(target.local.address)
      const own = familyOf(at)
      if (own === family) return isUnspecified(at) || isUnspecified(address) || sameAddress(at, address)
      return own === 6 && !target.onlyV6 && (isUnspecified(at) || target.bothLoopbacks === true)
    }) as T[]
    const own = matches.filter((target) => target.fallback !== true)
    const first = own[0] ?? matches[0]
    if (first !== undefined && own.length > 1) {
      this.#targets.delete(first)
      this.#targets.add(first)
    }
    return first
  }
}

/** Addresses of one family meet where either is the unspecified one; across families only `::` without V6ONLY does. A mapped one is IPv4. */
function overlaps (a: Held, b: Held): boolean {
  const [x, y] = [unmapped(a.local.address), unmapped(b.local.address)]
  if (x.tag === y.tag) return isUnspecified(x) || isUnspecified(y) || sameAddress(x, y)
  const six = familyOf(x) === 6 ? a : b
  return (isUnspecified(six.local.address) || six.bothLoopbacks === true) && six.onlyV6 !== true
}

const families = new WeakMap<Kernel, FamilyNet>()

export function familyNet (kernel: Kernel): FamilyNet {
  let net = families.get(kernel)
  if (net === undefined) {
    net = new FamilyNet(kernel.options.net, budgetOf(kernel), kernel.options.netNews)
    serveNames(net)
    families.set(kernel, net)
  }
  return net
}
