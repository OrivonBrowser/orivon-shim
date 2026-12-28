// `struct sockaddr` as the C library's headers lay it out: a 16-bit family first, then what the family holds. A port and
// an IP address are in network order. sockaddr_in is 16 bytes, sockaddr_in6 28, sockaddr_un 110, sockaddr_nl 12.

import { bytesOfText, textOfBytes } from '../../../fs/name-bytes.js'
import type { Call } from '../types.js'
import { type Endpoint, addressFromBytes, bytesOfAddress, familyOf } from './address.js'
import { fail } from './errnos.js'
import { AF } from './linux-numbers.js'

/** A Unix name: a path, or an abstract name (the bytes after the leading NUL), or none. */
export type UnixName =
  | { readonly kind: 'path', readonly path: string }
  | { readonly kind: 'abstract', readonly name: string }
  | { readonly kind: 'unnamed' }

export type Address =
  | { readonly family: 'inet', readonly endpoint: Endpoint }
  | { readonly family: 'unix', readonly name: UnixName }
  | { readonly family: 'netlink', readonly pid: number, readonly groups: number }
  | { readonly family: 'unspec' }

const latin = new TextDecoder('latin1')

/** Reads `length` bytes at `ptr`. A structure too short for its family is EINVAL. */
export function readAddress (call: Call, ptr: number, length: number): Address {
  const { memory } = call
  if (length < 2) fail('INVAL')
  if (length > 128) fail('INVAL')
  const bytes = memory.bytes(ptr, length).slice()
  const view = new DataView(bytes.buffer)
  const family = view.getUint16(0, true)
  if (family === AF.UNSPEC) return { family: 'unspec' }
  if (family === AF.INET) {
    if (length < 16) fail('INVAL')
    return { family: 'inet', endpoint: { port: view.getUint16(2), address: addressFromBytes(4, bytes.slice(4, 8)) } }
  }
  if (family === AF.INET6) {
    if (length < 24) fail('INVAL')
    return { family: 'inet', endpoint: { port: view.getUint16(2), address: addressFromBytes(6, bytes.slice(8, 24)) } }
  }
  if (family === AF.UNIX) {
    if (length > 110) fail('INVAL')
    const path = bytes.subarray(2)
    if (path.length === 0) return { family: 'unix', name: { kind: 'unnamed' } }
    if (path[0] === 0) return { family: 'unix', name: { kind: 'abstract', name: latin.decode(path.subarray(1)) } }
    const end = path.indexOf(0)
    return { family: 'unix', name: { kind: 'path', path: textOfBytes(end === -1 ? path : path.subarray(0, end)) } }
  }
  if (family === AF.NETLINK) {
    if (length < 12) fail('INVAL')
    return { family: 'netlink', pid: view.getUint32(4, true), groups: view.getUint32(8, true) }
  }
  return fail('AFNOSUPPORT')
}

/** The bytes of an address as `getsockname` and its kind answer it. */
export function addressBytes (address: Address): Uint8Array {
  if (address.family === 'inet') {
    const { endpoint } = address
    const six = familyOf(endpoint.address) === 6
    const out = new Uint8Array(six ? 28 : 16)
    const view = new DataView(out.buffer)
    view.setUint16(0, six ? AF.INET6 : AF.INET, true)
    view.setUint16(2, endpoint.port)
    out.set(bytesOfAddress(endpoint.address), six ? 8 : 4)
    return out
  }
  if (address.family === 'unix') {
    const { name } = address
    if (name.kind === 'unnamed') return Uint8Array.from([AF.UNIX, 0])
    const encoded = name.kind === 'path'
      ? Uint8Array.from([...bytesOfText(name.path), 0])
      : Uint8Array.from([0, ...Array.from(name.name, (c) => c.charCodeAt(0))])
    const out = new Uint8Array(2 + encoded.length)
    out[0] = AF.UNIX
    out.set(encoded, 2)
    return out
  }
  if (address.family === 'netlink') {
    const out = new Uint8Array(12)
    const view = new DataView(out.buffer)
    view.setUint16(0, AF.NETLINK, true)
    view.setUint32(4, address.pid, true)
    view.setUint32(8, address.groups, true)
    return out
  }
  return Uint8Array.from([0, 0])
}

/** Where a call answers an address: what fits of it, and its whole length, as Linux does. */
export interface AddressOut { readonly ptr: number, readonly lengthPtr: number }

/** Checks both pointers before the call does anything. A length below zero is EINVAL. */
export function addressOut (call: Call, ptr: number, lengthPtr: number): AddressOut | undefined {
  if (ptr === 0) return undefined
  if (lengthPtr === 0) fail('FAULT')
  const room = call.memory.readU32(lengthPtr)
  if (room > 0x7fffffff) fail('INVAL')
  call.memory.bytes(ptr, Math.min(room, 128))
  return { ptr, lengthPtr }
}

export function writeAddressTo (call: Call, out: AddressOut, address: Address): void {
  const bytes = addressBytes(address)
  const room = call.memory.readU32(out.lengthPtr)
  call.memory.bytes(out.ptr, Math.min(room, bytes.length)).set(bytes.subarray(0, room))
  call.memory.u32(out.lengthPtr, bytes.length)
}
