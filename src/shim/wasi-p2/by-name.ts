// What a program's address is reached by. It is the address itself. A program resolves a name and then connects to an
// address, while an app's grants usually name hosts: where the browser refuses the address for lack of a grant, the
// name it came from is asked for, so the grant Node's net.connect(name) meets is met here. The name is resolved again
// by the browser, so what a connect reached is checked against what the program was answered.

import type { Datagram, SendRefusal } from '../../contracts/handles.js'
import { formatAddress, parseAddress, type IpAddress, type ResolvedNames } from './addresses.js'

const denied = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'denied'

/**
 * Whether a connection asked of `name` for `asked` reached what the program chose: `asked` itself, or, where no other
 * name gave that address, another one the same name answered. A route that resolves the name itself reports no address.
 */
function reachedAsAsked (names: ResolvedNames, name: string, asked: IpAddress, got: string): boolean {
  const reached = parseAddress(got)
  if (reached === undefined || formatAddress(reached) === formatAddress(asked)) return true
  return names.namesFor(asked).length === 1 && names.namesFor(reached).includes(name)
}

/** Connects to `address` by `dial`, going by a name it was resolved from only where the address itself is refused. */
export async function dialResolvedAddress<T extends { readonly remoteAddress: string, close: () => Promise<void> }> (
  names: ResolvedNames, address: IpAddress, dial: (host: string) => Promise<T>
): Promise<T> {
  try {
    return await dial(formatAddress(address))
  } catch (refusal) {
    if (!denied(refusal)) throw refusal
    for (const name of names.namesFor(address)) {
      let socket: T
      try {
        socket = await dial(name)
      } catch (error) {
        if (denied(error)) continue
        throw error
      }
      if (reachedAsAsked(names, name, address, socket.remoteAddress)) return socket
      await socket.close().catch(() => {})
    }
    throw refusal
  }
}

/** Datagrams kept to be sent again by a name, should the address be refused: a send past this many is simply lost, as UDP's is. */
const KEPT = 64

interface Named { readonly address: string, readonly port: number, name: string, tried: number }

/**
 * The same for one datagram socket, which learns of a refusal after the send. A destination goes by its address until
 * the browser refuses it; what was sent meanwhile is then sent again by name, and a reply from any address of that name
 * is reported as the address the program sends to.
 */
export class DatagramNames {
  readonly #byName = new Map<string, Named>()
  #kept: Datagram[] = []

  constructor (private readonly names: ResolvedNames) {}

  /** What to hand orivon.net for a datagram to the address it names. */
  addressed (datagram: Datagram): Datagram {
    const known = this.#byName.get(`${datagram.address} ${datagram.port}`)
    if (known !== undefined) return { ...datagram, address: known.name }
    if (this.#namesOf(datagram.address).length > 0) {
      this.#kept.push({ ...datagram, data: datagram.data.slice() })
      if (this.#kept.length > KEPT) this.#kept.shift()
    }
    return datagram
  }

  /** What a refusal asks for: datagrams to send again, or the refusal to report, naming the program's own address. */
  refused (refusal: SendRefusal): { readonly resend: readonly Datagram[] } | { readonly report: SendRefusal } {
    const { address, port, code } = refusal
    const byName = [...this.#byName.values()].find((each) => each.name === address && each.port === port)
    if (byName !== undefined) {
      const next = code === 'denied' ? this.#namesOf(byName.address)[byName.tried++] : undefined
      if (next === undefined) return { report: { ...refusal, address: byName.address } }
      byName.name = next
      return { resend: [] }
    }
    if (code !== 'denied') return { report: refusal }
    // One of those sent before the address was found to be refused: they have all been sent again by now.
    if (this.#byName.has(`${address} ${port}`)) return { resend: [] }
    const mine = (each: Datagram): boolean => each.address === address && each.port === port
    const waiting = this.#kept.filter(mine)
    const [name] = this.#namesOf(address)
    if (waiting.length === 0 || name === undefined) return { report: refusal }
    this.#kept = this.#kept.filter((each) => !mine(each))
    this.#byName.set(`${address} ${port}`, { address, port, name, tried: 1 })
    return { resend: waiting.map((each) => ({ ...each, address: name })) }
  }

  /** Whether what is sent to `address` has one address to answer from: it is an address, or a name known to have one. */
  hearsOne (address: string): boolean {
    return parseAddress(address) !== undefined || this.names.addressesOf(address) === 1
  }

  /** The address the program knows a sender by. */
  sender (address: string, port: number): string {
    const parsed = parseAddress(address)
    if (parsed === undefined) return address
    const text = formatAddress(parsed)
    this.#kept = this.#kept.filter((each) => each.address !== text || each.port !== port)
    if (this.#byName.size === 0 || this.#byName.has(`${text} ${port}`)) return address
    const names = this.names.namesFor(parsed)
    return [...this.#byName.values()].find((each) => each.port === port && names.includes(each.name))?.address ?? address
  }

  #namesOf (address: string): readonly string[] {
    const parsed = parseAddress(address)
    return parsed === undefined ? [] : this.names.namesFor(parsed)
  }
}
