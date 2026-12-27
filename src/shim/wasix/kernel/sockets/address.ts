// The addresses a program passes and reads, as the C library lays them out: a tag, then the port and the address.
// Wasmer reads the port in the order the program's memory holds numbers and writes it in network order, and the C
// library detects which it got by binding and reading back, so both are kept.

import { type IpAddress, isLoopback, isUnspecified } from '../../../wasi-p2/addresses.js'
import type { GuestMemory } from '../../../wasi/memory.js'
import { fail } from './errnos.js'

export type Family = 4 | 6

/** The address families of `__wasi_addr_port_t`'s tag. */
export const Tag = { UNSPEC: 0, INET4: 1, INET6: 2, UNIX: 3 } as const

export interface Endpoint { readonly address: IpAddress, readonly port: number }

export function familyOf (address: IpAddress): Family {
  return address.tag === 'ipv4' ? 4 : 6
}

export function addressFromBytes (family: Family, bytes: Uint8Array): IpAddress {
  if (family === 4) return { tag: 'ipv4', val: [bytes[0] as number, bytes[1] as number, bytes[2] as number, bytes[3] as number] }
  return { tag: 'ipv6', val: Array.from({ length: 8 }, (_, i) => ((bytes[i * 2] as number) << 8) | (bytes[i * 2 + 1] as number)) }
}

export function bytesOfAddress (address: IpAddress): Uint8Array {
  if (address.tag === 'ipv4') return Uint8Array.from(address.val)
  return Uint8Array.from(address.val.flatMap((group) => [group >> 8, group & 0xff]))
}

export function anyAddress (family: Family): IpAddress {
  return addressFromBytes(family, new Uint8Array(16))
}

export function loopbackAddress (family: Family): IpAddress {
  return family === 4
    ? { tag: 'ipv4', val: [127, 0, 0, 1] }
    : { tag: 'ipv6', val: [0, 0, 0, 0, 0, 0, 0, 1] }
}

/**
 * The one address of its own a program is shown where the browser is online and tells none (local-addresses.ts): a private one, of a
 * network hardly anybody has, as a container behind a router has one. It says nothing of this computer.
 */
export const STAND_IN: IpAddress = { tag: 'ipv4', val: [10, 213, 77, 2] }

export const isStandIn = (address: IpAddress): boolean => sameAddress(unmapped(address), STAND_IN)

/** `0.0.0.0` or `::`, also as an IPv6 socket names the first. */
export const isAny = (address: IpAddress): boolean => isUnspecified(unmapped(address))

/** A connect or a datagram to the unspecified address reaches this computer, as Linux sends it to loopback. */
export function isHere (named: IpAddress): boolean {
  const address = unmapped(named)
  return isLoopback(address) || isUnspecified(address) || isStandIn(address)
}

/** `address` as a socket of `family` names it: Linux tells an IPv6 socket of an IPv4 peer as `::ffff:a.b.c.d`. */
export const seenBy = (family: Family, address: IpAddress): IpAddress => family === 6 ? mapped(address) : address

/** An IPv4 address as a socket that speaks both families names it: `::ffff:a.b.c.d`. An IPv6 address is itself. */
export function mapped (address: IpAddress): IpAddress {
  if (address.tag === 'ipv6') return address
  const [a, b, c, d] = address.val
  return { tag: 'ipv6', val: [0, 0, 0, 0, 0, 0xffff, (a << 8) | b, (c << 8) | d] }
}

/** The IPv4 address a mapped one stands for; any other address is itself. */
export function unmapped (address: IpAddress): IpAddress {
  if (address.tag === 'ipv4' || address.val[5] !== 0xffff || address.val.slice(0, 5).some((group) => group !== 0)) return address
  const [high, low] = [address.val[6] as number, address.val[7] as number]
  return { tag: 'ipv4', val: [high >> 8, high & 0xff, low >> 8, low & 0xff] }
}

export function sameAddress (a: IpAddress, b: IpAddress): boolean {
  return a.tag === b.tag && a.val.every((part, i) => part === b.val[i])
}

export function readEndpoint (memory: GuestMemory, ptr: number): Endpoint {
  const tag = memory.readU8(ptr)
  if (tag !== Tag.INET4 && tag !== Tag.INET6) fail('INVAL')
  const family: Family = tag === Tag.INET4 ? 4 : 6
  return { port: memory.readU16(ptr + 2), address: addressFromBytes(family, memory.bytes(ptr + 4, family === 4 ? 4 : 16)) }
}

/** `__wasi_addr_port_t` as far as an IP address reaches; an undefined endpoint is written as no address at all. */
export function writeEndpoint (memory: GuestMemory, ptr: number, endpoint: Endpoint | undefined): void {
  const out = memory.bytes(ptr, 20)
  out.fill(0)
  if (endpoint === undefined) return
  out[0] = familyOf(endpoint.address) === 4 ? Tag.INET4 : Tag.INET6
  out[2] = endpoint.port >> 8
  out[3] = endpoint.port & 0xff
  out.set(bytesOfAddress(endpoint.address), 4)
}

/** Bytes of one `__wasi_addr_ip_t`, as `resolve` fills an array of them. */
export const ADDRESS_SIZE = 18

export function writeAddress (memory: GuestMemory, ptr: number, address: IpAddress): void {
  const out = memory.bytes(ptr, ADDRESS_SIZE)
  out.fill(0)
  out[0] = familyOf(address) === 4 ? Tag.INET4 : Tag.INET6
  out.set(bytesOfAddress(address), 2)
}
