// What a wasi:sockets bind to an address asks orivon.net for (../bind-scope.ts, as the Node shims do).

import { bindTarget, type BindTarget } from '../bind-scope.js'
import { formatAddress, isLoopback, isUnspecified, type IpAddress } from './addresses.js'

/**
 * Loopback or every interface where the address says so, and otherwise the one address. A browser that opens no chosen
 * address refuses it, so that a program never listens wider than it asked: `address-not-bindable`. One of loopback's
 * other addresses is served on loopback there.
 */
export function bindTargetOf (address: IpAddress): BindTarget {
  if (isUnspecified(address)) return { scope: 'network' }
  const target = bindTarget(formatAddress(address))
  if (target !== undefined) return target
  if (isLoopback(address)) return { scope: 'local' }
  throw Object.assign(new Error('this browser binds no chosen address'), { name: 'OrivonError', code: 'unreachable', platformCode: 'EADDRNOTAVAIL' })
}
