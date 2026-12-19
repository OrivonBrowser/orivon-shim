// The order `dns.lookup` puts its answers in. Node asks the resolver for every address and arranges them by the
// default result order (`verbatim` in Node 24: the resolver's own order), unless the call names its own through
// `order`, or through the older `verbatim` flag. `orivon.net.lookup` gives the addresses in the resolver's order, so
// `verbatim` is what it gave and the other two split it by family without reordering within one.

import { invalidOption } from '../arg-errors.js'
import { validateOneOf } from './dns-args.js'

export type ResultOrder = 'verbatim' | 'ipv4first' | 'ipv6first'

const RESULT_ORDERS: readonly ResultOrder[] = ['verbatim', 'ipv4first', 'ipv6first']

let defaultOrder: ResultOrder = 'verbatim'

/** dns.getDefaultResultOrder(): what `lookup` uses when the call names no order. */
export function getDefaultResultOrder (): ResultOrder {
  return defaultOrder
}

/** dns.setDefaultResultOrder(order): `'verbatim'`, `'ipv4first'` or `'ipv6first'`; anything else is Node's `ERR_INVALID_ARG_VALUE`. */
export function setDefaultResultOrder (order: ResultOrder): void {
  defaultOrder = validateOneOf(order, 'dnsOrder', RESULT_ORDERS)
}

/** The order one `lookup` call asks for: its `order`, else its `verbatim` flag (`false` is `'ipv4first'`), else the default. A value of another type is Node's error. */
export function lookupOrder (options: { readonly verbatim?: unknown, readonly order?: unknown }): ResultOrder {
  let order = defaultOrder
  if (options.verbatim != null) {
    if (typeof options.verbatim !== 'boolean') throw invalidOption('verbatim', 'of type boolean', options.verbatim)
    order = options.verbatim ? 'verbatim' : 'ipv4first'
  }
  if (options.order != null) order = validateOneOf(options.order, 'options.order', RESULT_ORDERS)
  return order
}

/** `addresses` arranged by `order`; within one family the resolver's order stays. */
export function inOrder<T extends { readonly family: number | string }> (addresses: readonly T[], order: ResultOrder): readonly T[] {
  if (order === 'verbatim') return addresses
  const isV6 = (address: T): boolean => address.family === 6 || address.family === 'IPv6'
  const v4 = addresses.filter((address) => !isV6(address))
  const v6 = addresses.filter(isV6)
  return order === 'ipv4first' ? [...v4, ...v6] : [...v6, ...v4]
}
