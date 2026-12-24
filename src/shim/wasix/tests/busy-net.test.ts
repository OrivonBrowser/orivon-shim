// The browser gives a site a budget of calls, which its file calls and its sockets share: a program that opens a database
// and binds a socket in one moment is refused with `limit`, once. The kernel asks again, as the shim's files and `net` do.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { PathError } from '../../wasi/fds.js'
import { anyAddress } from '../kernel/sockets/address.js'
import { E } from '../kernel/sockets/errnos.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { localAddresses } from '../kernel/sockets/local-addresses.js'
import { resolveName } from '../kernel/sockets/resolve.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'

const call = undefined as unknown as Call
const any = { address: anyAddress(4), port: 0 }
const refused = (platformCode?: string): Error => Object.assign(new Error('too many calls at once'), { code: 'limit', ...(platformCode === undefined ? {} : { platformCode }) })

/** orivon.net that refuses the first `times` calls of each method, and how often each was asked. */
function busy (times: number, refusal: () => Error = () => refused()): { readonly net: SocketNet, readonly asked: Record<string, number> } {
  const asked: Record<string, number> = {}
  const method = (name: string, answer: () => unknown) => async () => {
    asked[name] = (asked[name] ?? 0) + 1
    if ((asked[name] as number) <= times) throw refusal()
    return answer()
  }
  const streams = (): object => ({ readable: new ReadableStream(), refusals: new ReadableStream(), writable: new WritableStream(), connections: new ReadableStream(), close: async () => {}, closed: new Promise(() => {}) })
  return {
    asked,
    net: {
      udpBind: method('udpBind', () => ({ ...streams(), localPort: 40_000, localAddress: '0.0.0.0' })),
      listen: method('listen', () => ({ ...streams(), localPort: 40_001, localAddress: '0.0.0.0' })),
      connect: method('connect', () => ({ ...streams(), localPort: 1, localAddress: '192.0.2.2', remotePort: 9, remoteAddress: '192.0.2.1' })),
      lookup: method('lookup', () => [{ address: '192.0.2.1', family: 4 }]),
      localAddresses: method('localAddresses', () => [{ address: '192.0.2.2', family: 4 }])
    } as unknown as SocketNet
  }
}

/** Runs `work` with every pause cut short. */
async function hurried<T> (work: Promise<T>): Promise<T> {
  let over = false
  const done = work.finally(() => { over = true })
  done.catch(() => {})
  while (!over) await vi.advanceTimersByTimeAsync(1000)
  return await done
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const CALLS: ReadonlyArray<readonly [string, (net: FamilyNet) => Promise<unknown>]> = [
  ['udpBind', async (net) => { await new UdpSocket(net, 4).bind(call, any) }],
  ['listen', async (net) => { const socket = new TcpSocket(net, 4); await socket.bind(call, any); await socket.listen(call, 8) }],
  ['lookup', async (net) => await resolveName(net, 'peer.example')],
  ['localAddresses', async (net) => await localAddresses(net)]
]

describe('a call of the network refused because the site made many at once', () => {
  it.each(CALLS)('%s is asked again until it is let in', async (name, run) => {
    const { net, asked } = busy(3)
    await hurried(run(new FamilyNet(net)))
    expect(asked[name]).toBe(4)
  })

  it.each(CALLS)('%s refused every time is ENOBUFS, never a full disk', async (_name, run) => {
    const error = await hurried(run(new FamilyNet(busy(Infinity).net))).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(PathError)
    expect((error as PathError).errno).toBe(E.NOBUFS)
  })

  it('a port that is taken is told at once', async () => {
    const { net, asked } = busy(Infinity, () => refused('EADDRINUSE'))
    const error = await new UdpSocket(new FamilyNet(net), 4).bind(call, { ...any, port: 5000 }).catch((failure: unknown) => failure)
    expect((error as PathError).errno).toBe(E.ADDRINUSE)
    expect(asked['udpBind']).toBe(1)
  })
})
