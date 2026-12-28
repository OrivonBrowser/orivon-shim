// The `blockList` option of `net.connect`, `net.Socket`, `net.createServer`, `net.Server` and `tls.createServer`: a
// `net.BlockList` the socket or server screens addresses with. Node reads it in the constructor (a value that is no
// `BlockList` throws, a falsy one is no option) and keeps it as the `blockList` property, which is read again at
// every connect and every accept, so a list assigned afterwards works as well. `tls.connect` takes none: a `TLSSocket`
// passes `net.Socket` a fixed set of options, and this is not one of them, so the option is neither checked nor
// honoured there.

import { invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { BlockList } from './block-list.js'

/** What a socket or a server asks of its list: Node calls `check(address, 'ipv4' | 'ipv6')` and nothing else. */
export interface AddressScreen {
  check (address: string, family: string): boolean
}

/** The list an options object names: `undefined` for no option or a falsy one, a throw for a value that is no `BlockList`. */
export function blockListOption (options: { readonly blockList?: unknown }): BlockList | undefined {
  const { blockList } = options
  if (!blockList) return undefined
  if (!BlockList.isBlockList(blockList)) throw invalidOption('blockList', 'an net.BlockList', blockList)
  return blockList as BlockList
}

/** Whether `screen` holds `address`, an address of IP version `version` (4 or 6). */
export function isBlocked (screen: AddressScreen | undefined, address: string, version: number): boolean {
  return Boolean(screen?.check(address, `ipv${String(version)}`))
}

/** Whether `screen` has anything to refuse: a list with no rule holds no address. */
export function screens (screen: AddressScreen | undefined): boolean {
  return screen !== undefined && (screen as { readonly rules?: readonly unknown[] }).rules?.length !== 0
}

/** The error a connect to a listed address ends with. */
export function ipBlocked (address: string): Error & { code: string } {
  return codedError(Error, 'ERR_IP_BLOCKED', `IP(${address}) is blocked by net.BlockList`)
}
