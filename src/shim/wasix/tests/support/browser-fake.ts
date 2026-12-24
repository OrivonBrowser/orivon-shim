// orivon.net and orivon.fs as a browser with the newer members has them, or as one without them: IPv6 under `family`,
// `datagramTtl`, `rmdir` and `readdir` with `kinds`. Addresses only, no sockets: peers are pushed in by the test.

import type { Orivon } from '../../../../contracts/capability-api.js'
import type { Datagram } from '../../../../contracts/handles.js'
import type { SocketNet } from '../../../wasi-p2/addresses.js'
import { parseAddress } from '../../../wasi-p2/addresses.js'
import { loopbackPair } from '../../kernel/sockets/loopback.js'

export interface FakeNet {
  readonly net: SocketNet
  /** Every listen and udpBind, as it was asked. */
  readonly asked: Array<{ readonly call: string, readonly port: number, readonly family: string | undefined }>
  /** What was sent: address, payload and TTL. */
  readonly sent: Array<{ readonly to: string, readonly data: string, readonly ttl: number | undefined }>
}

const endpoint = (address: string, port: number): { address: NonNullable<ReturnType<typeof parseAddress>>, port: number } => ({ address: parseAddress(address)!, port })
const taken = (): Error => Object.assign(new Error('taken'), { code: 'limit', platformCode: 'EADDRINUSE' })

export function fakeNet (newer: boolean, peers: readonly string[] = [], arriving: readonly Datagram[] = []): FakeNet {
  const asked: FakeNet['asked'] = []
  const sent: FakeNet['sent'] = []
  const held = new Set<string>()
  let ephemeral = 40_000
  const open = (protocol: string, opts: { port: number, scope?: string, family?: string }): { localAddress: string, localPort: number, free: () => void } => {
    asked.push({ call: protocol, port: opts.port, family: opts.family })
    const family = newer ? opts.family ?? 'ipv4' : 'ipv4'
    const port = opts.port === 0 ? ephemeral++ : opts.port
    const local = opts.scope !== 'network'
    const keys = (family === 'both' ? ['4', '6'] : [family === 'ipv6' ? '6' : '4']).map((version) => `${protocol}:${version}:${port}`)
    if (keys.some((key) => held.has(key))) throw taken()
    for (const key of keys) held.add(key)
    return {
      localAddress: family === 'ipv4' ? (local ? '127.0.0.1' : '0.0.0.0') : local ? '::1' : '::',
      localPort: port,
      free: () => { for (const key of keys) held.delete(key) }
    }
  }
  const net = {
    listen: async (opts: { port: number, scope?: string, family?: string }) => {
      const at = open('tcp', opts)
      return {
        localAddress: at.localAddress,
        localPort: at.localPort,
        connections: new ReadableStream({
          start (controller) {
            for (const [i, peer] of peers.entries()) {
              // An older browser binds IPv4 alone, which no IPv6 peer reaches.
              if (!newer && peer.includes(':')) continue
              const own = peer.includes(':') ? '2001:db8::1' : '192.0.2.1'
              controller.enqueue(loopbackPair(endpoint(peer, 5000 + i), endpoint(own, at.localPort))[1])
            }
          }
        }),
        close: async () => { at.free() }
      }
    },
    udpBind: async (opts: { port: number, scope?: string, family?: string }) => {
      const at = open('udp', opts)
      let push: ReadableStreamDefaultController<Datagram> | undefined
      return {
        localAddress: at.localAddress,
        localPort: at.localPort,
        ...(newer ? { datagramTtl: true } : {}),
        readable: new ReadableStream<Datagram>({ start: (controller) => { push = controller } }),
        refusals: new ReadableStream(),
        writable: new WritableStream<Datagram>({
          write: (datagram) => {
            sent.push({ to: datagram.address, data: new TextDecoder().decode(datagram.data), ttl: (datagram as { ttl?: number }).ttl })
            if (datagram.data[0] === 'b'.charCodeAt(0) || (!newer && datagram.data[0] === 'c'.charCodeAt(0))) {
              for (const each of arriving) push?.enqueue(each)
            }
          }
        }),
        close: async () => { at.free() }
      }
    },
    connect: async () => { throw Object.assign(new Error('no'), { code: 'unreachable' }) },
    lookup: async () => []
  }
  return { net: net as unknown as SocketNet, asked, sent }
}

/** `fs` with `rmdir` and `kinds: true` on top of it, as a newer browser answers them. */
export function newerFs (fs: Orivon['fs']): Orivon['fs'] {
  const refuse = (code: string, platformCode: string): never => { throw Object.assign(new Error(platformCode), { name: 'OrivonError', code, platformCode }) }
  return {
    ...fs,
    readdir: (async (path: string, opts?: { kinds?: boolean }) => {
      const names = await fs.readdir(path)
      if (opts?.kinds !== true) return names
      return await Promise.all(names.map(async (name) => {
        const stat = await fs.stat(path === '.' ? name : `${path}/${name}`)
        return { name, isFile: stat.isFile, isDirectory: stat.isDirectory }
      }))
    }) as Orivon['fs']['readdir'],
    rmdir: async (path: string) => {
      const stat = await fs.stat(path)
      if (!stat.isDirectory) refuse('invalid', 'ENOTDIR')
      if ((await fs.readdir(path)).length > 0) refuse('exists', 'ENOTEMPTY')
      await fs.rm(path, { recursive: true })
    }
  } as Orivon['fs']
}
