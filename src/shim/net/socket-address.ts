// `net.SocketAddress`: an IP address, a port and (for IPv6) a flow label, immutable once made. A pure value: it opens
// nothing and asks for no permission. The class keeps Node's shape (state under two symbols, `isSocketAddress` asking
// for the first), because `BlockList` and a program's own checks read it through `isSocketAddress`.

import { outOfRangeError } from '../arg-errors.js'
import { validatePort } from './args.js'
import { formatAddress, parseIPv4, parseIPv6, type Address, type Family } from './ip-address.js'
import { kInspect, inspectValue, type Inspect, type InspectOptions } from './inspect-value.js'
import { invalidAddress, invalidArgValue, validateObject, validateString, validateUint32 } from './validators.js'

const MAX_FLOW_LABEL = 0xfffff

/** Where a `SocketAddress` keeps what it was made of. */
export const kHandle = Symbol('kHandle')
const kDetail = Symbol('kDetail')

/** The state behind a `SocketAddress`: what `BlockList` compares and prints. */
export interface SocketAddressHandle {
  readonly address: Address
  readonly port: number
  readonly flowlabel: number
}

interface SocketAddressOptions {
  readonly address?: unknown
  readonly port?: unknown
  readonly family?: unknown
  readonly flowlabel?: unknown
}

interface Detail {
  readonly address: string
  readonly port: number
  readonly family: Family
}

/** The address a family names in `text`, or undefined; a NUL ends the text, as it ends the C string Node hands libuv. */
function parseFor (family: Family, text: string): Address | undefined {
  const end = text.indexOf('\0')
  const cut = end === -1 ? text : text.slice(0, end)
  return family === 'ipv4' ? parseIPv4(cut) : parseIPv6(cut)
}

export class SocketAddress {
  declare [kHandle]: SocketAddressHandle
  declare [kDetail]: Detail

  static isSocketAddress (value: unknown): boolean {
    return (value as { [kHandle]?: unknown } | null | undefined)?.[kHandle] !== undefined
  }

  constructor (options: SocketAddressOptions = {}) {
    validateObject(options, 'options')
    let { family = 'ipv4' } = options
    const {
      address = (family === 'ipv4' ? '127.0.0.1' : '::'),
      port = 0,
      flowlabel = 0
    } = options

    if (typeof (family as { toLowerCase?: unknown } | null | undefined)?.toLowerCase === 'function') {
      family = (family as { toLowerCase: () => unknown }).toLowerCase()
    }
    if (family !== 'ipv4' && family !== 'ipv6') throw invalidArgValue('options.family', options.family)

    validateString(address, 'options.address')
    validatePort(port, 'options.port')
    validateUint32(flowlabel, 'options.flowlabel', false)

    const parsed = parseFor(family, address)
    if (parsed === undefined) throw invalidAddress()
    // An IPv6 flow label has twenty bits. Node's check of that is an assertion that ends the process; here it is a RangeError.
    if (family === 'ipv6' && flowlabel > MAX_FLOW_LABEL) throw outOfRangeError('options.flowlabel', `>= 0 && <= ${String(MAX_FLOW_LABEL)}`, flowlabel)
    this[kHandle] = { address: parsed, port: Number(port) | 0, flowlabel: family === 'ipv6' ? flowlabel : 0 }
    this[kDetail] = { address: formatAddress(parsed), port: this[kHandle].port, family }
  }

  get address (): string {
    return this[kDetail].address
  }

  get port (): number {
    return this[kDetail].port
  }

  get family (): Family {
    return this[kDetail].family
  }

  get flowlabel (): number {
    return this[kHandle].flowlabel
  }

  toJSON (): { address: string, port: number, family: Family, flowlabel: number } {
    return {
      address: this.address,
      port: this.port,
      family: this.family,
      flowlabel: this.flowlabel
    }
  }

  [kInspect] (depth: number, options: InspectOptions, inspect: Inspect = inspectValue): SocketAddress | string {
    if (depth < 0) return this
    const opts = { ...options, depth: options.depth == null ? null : options.depth - 1 }
    return `SocketAddress ${inspect(this.toJSON(), opts)}`
  }

  /**
   * Reads an `address:port` text into a SocketAddress, or undefined when it names none. The text is read as the host
   * and port of a URL, so `256` is `0.0.1.0`, `[::1]:80` holds an IPv6 address, and a default port of http (80)
   * reads as 0, exactly as Node's is.
   */
  static parse (input: string): SocketAddress | undefined {
    validateString(input, 'input')
    try {
      const { hostname: address, port } = new URL(`http://${input}`)
      if (address.startsWith('[') && address.endsWith(']')) {
        return new SocketAddress({ address: address.slice(1, -1), port: Number(port) | 0, family: 'ipv6' })
      }
      return new SocketAddress({ address, port: Number(port) | 0 })
    } catch {
      // Not an address: undefined, as Node answers.
    }
    return undefined
  }
}
