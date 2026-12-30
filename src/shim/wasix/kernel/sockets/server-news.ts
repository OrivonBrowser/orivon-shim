// What whoever started the programs hears of their network: a TCP port one of them listens on, one it no longer does, and a
// listen or a connect that the site's permissions, or another program of the computer, refused. A page that shows what a
// program serves needs no connection of its own to see whether it is up, and so no permission to make one.

import { formatAddress, type IpAddress, isLoopback } from '../../../wasi-p2/addresses.js'
import { E } from '../../errno.js'
import { type Endpoint, familyOf, unmapped } from './address.js'

/** `outside`: whether the computer's other programs reach it, a page the site shows among them. */
export interface ServerAt { readonly address: string, readonly port: number, readonly family: 'IPv4' | 'IPv6', readonly outside: boolean }

/** `address` is a name where the program asked for one. EADDRINUSE: another program of the computer has the port. */
export interface NetRefusal { readonly syscall: 'listen' | 'connect' | 'getaddrinfo', readonly address: string, readonly port?: number, readonly code: 'EACCES' | 'EADDRINUSE' }

export type NetNews =
  | { readonly event: 'listening' | 'unlistening', readonly at: ServerAt }
  | { readonly event: 'refused', readonly what: NetRefusal }

/** Ports a developer is told of: a program that tries one after another says it with the first. */
const MOST_SAID = 16

/** As Node writes it: `::1`, not every group of it. */
const written = (address: IpAddress): string => address.tag === 'ipv4' ? formatAddress(address) : new URL(`http://[${formatAddress(address)}]`).hostname.slice(1, -1)

const CODES = new Map<number, NetRefusal['code']>([[E.ACCES as number, 'EACCES'], [E.ADDRINUSE as number, 'EADDRINUSE']])

export class NetTold {
  /** The sockets that listen at each place: those that share a port are one server to whoever hears. */
  readonly #servers = new Map<string, number>()

  readonly #said = new Set<string>()

  constructor (private readonly tell: ((news: NetNews) => void) | undefined) {}

  /** A socket listens; answers what says that it no longer does. */
  listening (local: Endpoint, outside: boolean): () => void {
    const { tell } = this
    if (tell === undefined) return () => {}
    const at: ServerAt = { address: written(local.address), port: local.port, family: familyOf(unmapped(local.address)) === 6 ? 'IPv6' : 'IPv4', outside }
    const key = `${at.address} ${String(at.port)} ${String(outside)}`
    const count = this.#servers.get(key) ?? 0
    this.#servers.set(key, count + 1)
    if (count === 0) tell({ event: 'listening', at })
    let over = false
    return () => {
      if (over) return
      over = true
      const left = (this.#servers.get(key) as number) - 1
      if (left > 0) { this.#servers.set(key, left); return }
      this.#servers.delete(key)
      tell({ event: 'unlistening', at })
    }
  }

  /**
   * A program was refused the port it asked for: all it hears is EACCES, which on Linux no such port gives, so the developer is
   * told what the site has to ask for, once for each port.
   */
  mayNot (kind: 'tcp.listen' | 'udp.bind', address: IpAddress, port: number): void {
    const place = `${kind} ${String(port)}`
    if (this.#said.has(place) || this.#said.size >= MOST_SAID) return
    this.#said.add(place)
    const scope = isLoopback(unmapped(address)) ? 'local' : 'network'
    console.warn(`orivon WASIX host: ${kind} ${written(address)}:${String(port)} refused, EACCES: the manifest needs capabilities.net.${kind}.${scope}`)
  }

  /** A call that failed with `errno`: told where it was refused, and not where it only went wrong. */
  failed (syscall: NetRefusal['syscall'], errno: number, address: IpAddress | string, port?: number): void {
    const code = CODES.get(errno)
    // A connect out of a port that is taken is the program's own doing.
    if (code === undefined || (code === 'EADDRINUSE' && syscall !== 'listen')) return
    this.tell?.({ event: 'refused', what: { syscall, address: typeof address === 'string' ? address : written(address), ...(port === undefined ? {} : { port }), code } })
  }
}
