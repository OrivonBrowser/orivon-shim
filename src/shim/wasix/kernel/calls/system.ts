// What belongs to the machine rather than the program: its network card and a snapshot of the runtime. Nothing here
// changes anything of the computer's network. `port_addr_list` lists its addresses; each other `port_*` checks its
// arguments as `wasmer run --net` does and answers NOTSUP, which is what it answers on a computer with an ordinary
// network. (The clock a program sets is its own, and is answered where clocks are read: guest/local/clocks.ts.)

import { E } from '../errno.js'
import { pathText } from '../programs/arguments.js'
import { familyNet } from '../sockets/family.js'
import { CIDR_SIZE, listedAddresses, writeCidr } from '../sockets/local-addresses.js'
import type { Call, CallFamily } from '../types.js'

/** The bits of `stream_security`: unencrypted, any, classic and double encryption. */
const SECURITY = new Set([1, 2, 4, 8])
/** The address families an IP address or a CIDR block may name: IPv4 and IPv6. */
const IP_FAMILIES = new Set([1, 2])
/** The bytes of `__wasi_addr_t`, `__wasi_addr_cidr_t` and an optional timestamp, so a pointer past memory is a MEMVIOLATION. */
const ADDRESS_BYTES = 110
const CIDR_BYTES = 28

/** The tag an argument structure starts with, the whole structure having been checked to lie in memory. */
function tagOf (call: Call, ptr: number, size: number): number {
  return call.memory.bytes(ptr, size)[0] as number
}

const isAddress = (call: Call, ptr: number): boolean => IP_FAMILIES.has(tagOf(call, ptr, ADDRESS_BYTES))
const isCidr = (call: Call, ptr: number): boolean => IP_FAMILIES.has(tagOf(call, ptr, CIDR_BYTES))

const unsupported = (valid: boolean): number => valid ? E.NOTSUP : E.INVAL

export const systemCalls: CallFamily = {
  port_bridge: (call, network: number, networkLength: number, token: number, tokenLength: number, security: number) => {
    pathText(call.memory, network, networkLength)
    pathText(call.memory, token, tokenLength)
    return unsupported(SECURITY.has(security))
  },
  port_unbridge: () => E.NOTSUP,
  port_dhcp_acquire: () => E.NOTSUP,
  port_mac: () => E.NOTSUP,
  port_addr_add: (call, cidr: number) => unsupported(isCidr(call, cidr)),
  port_addr_remove: (call, address: number) => unsupported(isAddress(call, address)),
  port_addr_clear: () => E.NOTSUP,
  // As Wasmer: the count is written first, and a list with too little room is OVERFLOW.
  port_addr_list: async (call, list: number, countPtr: number) => {
    const room = call.memory.readU32(countPtr)
    const found = await listedAddresses(familyNet(call.kernel))
    call.memory.u32(countPtr, found.length)
    if (found.length > room) return E.OVERFLOW
    found.forEach((address, i) => { writeCidr(call.memory, list + i * CIDR_SIZE, address) })
    return E.SUCCESS
  },
  port_gateway_set: (call, address: number) => unsupported(isAddress(call, address)),
  // The reference does not refuse an odd tag of the two optional times.
  port_route_add: (call, cidr: number, via: number) => unsupported(isCidr(call, cidr) && isAddress(call, via)),
  port_route_remove: (call, address: number) => unsupported(isAddress(call, address)),
  port_route_clear: () => E.NOTSUP,
  port_route_list: (call, _list: number, countPtr: number) => {
    call.memory.readU32(countPtr)
    return E.NOTSUP
  },
  // The runtime keeps no journal of the program's state, so there is nothing to snapshot and nothing to report.
  proc_snapshot: () => E.SUCCESS
}
