// The requests `ioctl` asks of a socket: the card list and what each card is, and how much is queued. `struct ifreq` is
// 32 bytes, the name in the first 16 and a union after it; `struct ifconf` is its length and a pointer.

import type { Call } from '../types.js'
import { bytesOfAddress } from './address.js'
import { E, fail, failWith } from './errnos.js'
import type { FamilyNet } from './family.js'
import { AF } from './linux-numbers.js'
import { type Card, cards } from './netif.js'
import type { Socket } from './socket.js'

const IFREQ = 32
const SIOC = {
  ATMARK: 0x8905, OUTQ: 0x5411, GIFNAME: 0x8910, GIFCONF: 0x8912, GIFFLAGS: 0x8913, SIFFLAGS: 0x8914, GIFADDR: 0x8915,
  GIFDSTADDR: 0x8917, GIFBRDADDR: 0x8919, GIFNETMASK: 0x891b, GIFMETRIC: 0x891d, GIFMTU: 0x8921, GIFHWADDR: 0x8927,
  GIFINDEX: 0x8933, GIFTXQLEN: 0x8942, GIFBR: 0x8940
} as const
/** What changes a card, which an ordinary user may not: SIOCS*. */
const CHANGES: ReadonlySet<number> = new Set([0x8914, 0x8916, 0x8918, 0x891a, 0x891c, 0x891e, 0x8922, 0x8924, 0x8943, 0x890b, 0x890c])
const ENOPKG = 221

function nameAt (call: Call, ptr: number): string {
  const bytes = call.memory.bytes(ptr, 16)
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(bytes.slice(0, end === -1 ? 16 : end))
}

const ADDRESSES: ReadonlySet<number> = new Set([SIOC.GIFADDR, SIOC.GIFDSTADDR, SIOC.GIFBRDADDR, SIOC.GIFNETMASK])

/** A `sockaddr_in` in the union, at 16 of the ifreq. */
function writeIn (call: Call, at: number, bytes: Uint8Array): void {
  const out = call.memory.bytes(at + 16, 16)
  out.fill(0)
  out[0] = AF.INET
  out.set(bytes, 4)
}

function maskOf (prefix: number): Uint8Array {
  return Uint8Array.from({ length: 4 }, (_, i) => (0xff00 >> Math.max(0, Math.min(8, prefix - 8 * i))) & 0xff)
}

async function card (net: FamilyNet, call: Call, argument: number): Promise<Card> {
  const name = nameAt(call, argument)
  return (await cards(net)).find((c) => c.name === name) ?? fail('NODEV')
}

export async function interfaceIoctl (net: FamilyNet, socket: Socket, call: Call, request: number, argument: number): Promise<number | undefined> {
  const out = (value: number): number => { call.memory.u32(argument, value); return 0 }
  // Only a stream has a mark, and nothing here ever stands at one.
  if (request === SIOC.ATMARK) return socket.filetype === 6 ? out(0) : failWith(E.NOTTY as number)
  if (request === SIOC.OUTQ) return out(socket.unsent())
  if (request === SIOC.GIFBR) return failWith(ENOPKG)
  if (CHANGES.has(request)) return failWith(E.PERM as number)
  if (request === SIOC.GIFCONF) {
    const room = call.memory.readU32(argument)
    const buffer = call.memory.readU32(argument + 4)
    const rows = (await cards(net)).flatMap((c) => c.addresses.filter((a) => a.address.tag === 'ipv4').map((a) => ({ name: c.name, address: a })))
    if (buffer === 0) return out(rows.length * IFREQ)
    const fit = rows.slice(0, Math.floor(room / IFREQ))
    fit.forEach((row, i) => {
      const at = buffer + i * IFREQ
      call.memory.bytes(at, IFREQ).fill(0)
      call.memory.bytes(at, 16).set(new TextEncoder().encode(row.name))
      writeIn(call, at, bytesOfAddress(row.address.address))
    })
    return out(fit.length * IFREQ)
  }
  if (request === SIOC.GIFNAME) {
    const index = call.memory.readU32(argument + 16)
    const found = (await cards(net)).find((c) => c.index === index) ?? fail('NODEV')
    const name = call.memory.bytes(argument, 16)
    name.fill(0)
    name.set(new TextEncoder().encode(found.name))
    return 0
  }
  if (!Object.values(SIOC).includes(request as never)) return undefined
  // The addresses of a card are IPv4's to answer: a socket of another family has no such request.
  if (socket.family !== 4 && ADDRESSES.has(request)) return failWith(E.NOTTY as number)
  const found = await card(net, call, argument)
  const address = found.addresses.find((a) => a.address.tag === 'ipv4')
  switch (request) {
    case SIOC.GIFFLAGS: call.memory.u16(argument + 16, found.flags); return 0
    case SIOC.GIFMTU: call.memory.u32(argument + 16, found.mtu); return 0
    case SIOC.GIFINDEX: call.memory.u32(argument + 16, found.index); return 0
    case SIOC.GIFMETRIC: call.memory.u32(argument + 16, 0); return 0
    case SIOC.GIFTXQLEN: call.memory.u32(argument + 16, 1000); return 0
    case SIOC.GIFHWADDR: {
      const union = call.memory.bytes(argument + 16, 16)
      union.fill(0)
      // orivon.net names no hardware address, so every card's reads as zero, as loopback's does.
      new DataView(union.buffer, union.byteOffset, 2).setUint16(0, found.type, true)
      return 0
    }
    default: {
      if (address === undefined) return failWith(E.ADDRNOTAVAIL as number)
      const own = bytesOfAddress(address.address)
      const mask = maskOf(address.prefix)
      if (request === SIOC.GIFNETMASK) writeIn(call, argument, mask)
      else if (request === SIOC.GIFBRDADDR) writeIn(call, argument, found.name === 'lo' ? new Uint8Array(4) : own.map((byte, i) => byte | (~(mask[i] as number) & 0xff)))
      else writeIn(call, argument, own)
      return 0
    }
  }
}
