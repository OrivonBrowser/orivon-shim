// `net.BlockList`: a set of addresses, ranges and subnets to check an address against. A pure value: it holds rules
// and compares addresses, opens nothing and asks for no permission. The rules are kept as Node keeps them, most
// recent first, and the text of a rule is Node's (`Subnet: IPv4 192.168.1.0/24`), which `rules`, `toJSON` and
// `fromJSON` share.

import { invalidArgType } from '../arg-errors.js'
import { addressesMatch, compareAddresses, formatAddress, isInNetwork, type Address } from './ip-address.js'
import { kInspect, inspectValue, type Inspect, type InspectOptions } from './inspect-value.js'
import { SocketAddress, kHandle as kSocketAddressHandle, type SocketAddressHandle } from './socket-address.js'
import { invalidArgValue, validateInt32, validateString } from './validators.js'

// The IPv6 forms of a rule's text. A dotted tail is read whole, as a list writes an IPv4-mapped address; Node reads
// only the digits before the first dot, and restores another address or none.
const IPV6 = String.raw`([0-9a-fA-F:]{1,39}(?:(?<=:\d{1,3})(?:\.\d{1,3}){3})?)`
const IPV6_SUBNET = new RegExp(String.raw`Subnet: IPv6 ${IPV6}\/([0-9]{1,3})`, 'i')
const IPV6_ADDRESS = new RegExp(`Address: IPv6 ${IPV6}`, 'i')
const IPV6_RANGE = new RegExp(`Range: IPv6 ${IPV6}-${IPV6}`, 'i')

const kHandle = Symbol('kHandle')

type Rule =
  | { readonly kind: 'address', readonly address: Address }
  | { readonly kind: 'range', readonly start: Address, readonly end: Address }
  | { readonly kind: 'subnet', readonly network: Address, readonly prefix: number }

const familyName = (address: Address): string => address.family === 'ipv4' ? 'IPv4' : 'IPv6'

/** The rules of one list, oldest first (a rule is added at the end, and the list is read from the end). */
class Rules {
  readonly #rules: Rule[] = []

  addAddress (address: SocketAddressHandle): void {
    this.#rules.push({ kind: 'address', address: address.address })
  }

  /** False, adding nothing, when `start` comes after `end`; addresses that cannot be ordered are accepted. */
  addRange (start: SocketAddressHandle, end: SocketAddressHandle): boolean {
    if (compareAddresses(start.address, end.address) === 1) return false
    this.#rules.push({ kind: 'range', start: start.address, end: end.address })
    return true
  }

  addSubnet (network: SocketAddressHandle, prefix: number): void {
    this.#rules.push({ kind: 'subnet', network: network.address, prefix })
  }

  check (address: SocketAddressHandle): boolean {
    const candidate = address.address
    for (let index = this.#rules.length - 1; index >= 0; index--) {
      const rule = this.#rules[index]!
      if (rule.kind === 'address') {
        if (addressesMatch(rule.address, candidate)) return true
      } else if (rule.kind === 'range') {
        const fromStart = compareAddresses(candidate, rule.start)
        const toEnd = compareAddresses(candidate, rule.end)
        if ((fromStart === 1 || fromStart === 0) && (toEnd === -1 || toEnd === 0)) return true
      } else if (isInNetwork(candidate, rule.network, rule.prefix)) {
        return true
      }
    }
    return false
  }

  getRules (): string[] {
    const texts: string[] = []
    for (let index = this.#rules.length - 1; index >= 0; index--) {
      const rule = this.#rules[index]!
      if (rule.kind === 'address') texts.push(`Address: ${familyName(rule.address)} ${formatAddress(rule.address)}`)
      else if (rule.kind === 'range') texts.push(`Range: ${familyName(rule.start)} ${formatAddress(rule.start)}-${formatAddress(rule.end)}`)
      else texts.push(`Subnet: ${familyName(rule.network)} ${formatAddress(rule.network)}/${String(rule.prefix)}`)
    }
    return texts
  }
}

/** The SocketAddress a method of the list was given, or one made from its text and `family`. */
function socketAddressOf (value: unknown, name: string, family: unknown): SocketAddress {
  if (SocketAddress.isSocketAddress(value)) return value as SocketAddress
  validateString(value, name)
  validateString(family, 'family')
  return new SocketAddress({ address: value, family })
}

export class BlockList {
  declare [kHandle]: Rules

  constructor () {
    this[kHandle] = new Rules()
  }

  /** Whether `value` is a BlockList. */
  static isBlockList (value: unknown): boolean {
    return (value as { [kHandle]?: unknown } | null | undefined)?.[kHandle] !== undefined
  }

  [kInspect] (depth: number, options: InspectOptions, inspect: Inspect = inspectValue): BlockList | string {
    if (depth < 0) return this
    const opts = { ...options, depth: options.depth == null ? null : options.depth - 1 }
    return `BlockList ${inspect({ rules: this.rules }, opts)}`
  }

  addAddress (address: unknown, family: unknown = 'ipv4'): void {
    this[kHandle].addAddress(socketAddressOf(address, 'address', family)[kSocketAddressHandle])
  }

  addRange (start: unknown, end: unknown, family: unknown = 'ipv4'): void {
    const first = socketAddressOf(start, 'start', family)
    const last = socketAddressOf(end, 'end', family)
    if (!this[kHandle].addRange(first[kSocketAddressHandle], last[kSocketAddressHandle])) {
      throw invalidArgValue('start', first, 'must come before end')
    }
  }

  addSubnet (network: unknown, prefix: unknown, family: unknown = 'ipv4'): void {
    const base = socketAddressOf(network, 'network', family)
    validateInt32(prefix, 'prefix', 0, base.family === 'ipv4' ? 32 : 128)
    this[kHandle].addSubnet(base[kSocketAddressHandle], prefix)
  }

  check (address: unknown, family: unknown = 'ipv4'): boolean {
    let socketAddress: SocketAddress
    if (SocketAddress.isSocketAddress(address)) {
      socketAddress = address as SocketAddress
    } else {
      validateString(address, 'address')
      validateString(family, 'family')
      try {
        socketAddress = new SocketAddress({ address, family })
      } catch {
        // Not an address of that family: no rule holds it.
        return false
      }
    }
    return this[kHandle].check(socketAddress[kSocketAddressHandle])
  }

  /** Adds the rules a list of rule texts holds; a text that is none of the three forms is skipped, one that is a form with a bad address throws. */
  #parseIPInfo (data: readonly string[]): void {
    for (const item of data) {
      if (item.includes('IPv4')) {
        const subnetMatch = item.match(/Subnet: IPv4 (\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})/)
        if (subnetMatch !== null) {
          const { 1: network, 2: prefix } = subnetMatch
          this.addSubnet(network, Number.parseInt(prefix!), 'ipv4')
          continue
        }
        const addressMatch = item.match(/Address: IPv4 (\d{1,3}(?:\.\d{1,3}){3})/)
        if (addressMatch !== null) {
          this.addAddress(addressMatch[1])
          continue
        }
        const rangeMatch = item.match(/Range: IPv4 (\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3})/)
        if (rangeMatch !== null) {
          const { 1: start, 2: end } = rangeMatch
          this.addRange(start, end)
          continue
        }
      }
      if (item.includes('IPv6')) {
        const subnetMatch = item.match(IPV6_SUBNET)
        if (subnetMatch !== null) {
          const { 1: network, 2: prefix } = subnetMatch
          this.addSubnet(network, Number.parseInt(prefix!), 'ipv6')
          continue
        }
        const addressMatch = item.match(IPV6_ADDRESS)
        if (addressMatch !== null) {
          this.addAddress(addressMatch[1], 'ipv6')
          continue
        }
        const rangeMatch = item.match(IPV6_RANGE)
        if (rangeMatch !== null) {
          const { 1: start, 2: end } = rangeMatch
          this.addRange(start, end, 'ipv6')
          continue
        }
      }
    }
  }

  toJSON (): string[] {
    return this.rules
  }

  /** Adds the rules of `data`: an array of rule texts, or the JSON text of one (what `JSON.stringify(blockList)` gives). */
  fromJSON (data: unknown): void {
    if (Array.isArray(data)) {
      for (const item of data) {
        if (typeof item !== 'string') throw invalidArgType('data', 'of type string or string[]', data)
      }
    } else if (typeof data !== 'string') {
      throw invalidArgType('data', 'of type string or string[]', data)
    } else {
      data = JSON.parse(data) as unknown
      if (!Array.isArray(data)) throw invalidArgType('data', 'of type string or string[]', data)
      for (const item of data) {
        if (typeof item !== 'string') throw invalidArgType('data', 'of type string or string[]', data)
      }
    }
    this.#parseIPInfo(data as string[])
  }

  get rules (): string[] {
    return this[kHandle].getRules()
  }
}
