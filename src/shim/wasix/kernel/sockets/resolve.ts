// What `resolve` answers: a literal address is itself, `localhost` is this computer, and any other name is asked of
// orivon.net.lookup, which also remembers it so the connect that follows is made by name and checked against the
// grant the site declared.

import { parseAddress, type IpAddress } from '../../../wasi-p2/addresses.js'
import { loopbackAddress } from './address.js'
import { failWith, socketErrno } from './errnos.js'
import type { FamilyNet } from './family.js'

export async function resolveName (net: FamilyNet, name: string): Promise<IpAddress[]> {
  const literal = parseAddress(name)
  if (literal !== undefined) return [literal]
  const lower = name.toLowerCase().replace(/\.$/, '')
  if (lower === 'localhost' || lower.endsWith('.localhost')) return [loopbackAddress(4), loopbackAddress(6)]
  const found = await net.need().lookup({ hostname: name }).catch((error: unknown) => {
    const errno = socketErrno(error)
    net.told.failed('getaddrinfo', errno, lower)
    return failWith(errno)
  })
  return found.flatMap((entry) => {
    const address = parseAddress(entry.address)
    if (address === undefined) return []
    net.names.remember(name, address)
    return [address]
  })
}
