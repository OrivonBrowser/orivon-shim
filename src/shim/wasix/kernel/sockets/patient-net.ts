// orivon.net as the kernel's sockets call it. The browser gives a site one budget of calls for its files, its sockets and
// its names, and refuses what is over it with `limit` before anything runs. A program that opens a database while it binds a
// socket meets that for an instant, which no computer tells it of, so the call is asked again as the shim's files and `net`
// ask theirs (../../../limit-retry.ts). A port that is taken is worded as `limit` too, and is told at once.

import { retryLimited, retryLimitedListen } from '../../../limit-retry.js'
import type { SocketNet } from '../../../wasi-p2/addresses.js'

const AGAIN: Readonly<Record<string, typeof retryLimited>> = {
  udpBind: retryLimitedListen, listen: retryLimitedListen, connect: retryLimitedListen, lookup: retryLimited, localAddresses: retryLimited
}

export function patientNet (net: SocketNet): SocketNet {
  return new Proxy(net, {
    get: (target, name) => {
      const member: unknown = Reflect.get(target, name)
      const again = typeof name === 'string' && Object.hasOwn(AGAIN, name) ? AGAIN[name] : undefined
      if (again === undefined || typeof member !== 'function') return member
      return async (...args: unknown[]) => await again(async () => await Reflect.apply(member, target, args))
    }
  })
}
