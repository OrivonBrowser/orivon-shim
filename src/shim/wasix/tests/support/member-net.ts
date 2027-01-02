// orivon.net as a browser with the newer members holds it, over this computer's sockets: groups, `reuseAddress` and
// `connect` on UDP, `address` on `listen` and `udpBind`, `localPort` on `connect`, `TcpSocket.reset` and `resolve`. A network
// scope binds every interface here, as a test of multicast needs.

import { createSocket } from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { connect, createServer, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { Datagram, SendRefusal, TcpServer, TcpSocket, UdpSocket } from '../../../../contracts/handles.js'
import type { SocketNet } from '../../../wasi-p2/addresses.js'
import { fakeResolve } from './fake-dns.js'
import { realResolve } from './real-dns.js'

export interface MemberGrants {
  /** `udp.discovery`: without it a join is `denied`. */
  readonly discovery?: boolean
  /** Asks this computer's name servers; without it, a table of records (fake-dns.ts). */
  readonly realNames?: boolean
}

const failed = (error: NodeJS.ErrnoException): Error => Object.assign(new Error(error.message), {
  code: error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET' ? 'reset' : 'unavailable', platformCode: error.code
})

function tcpSocket (raw: Socket): TcpSocket & { reset: () => Promise<void> } {
  let ended = false
  raw.on('error', () => {})
  const readable = new ReadableStream<Uint8Array>({
    start (controller) {
      raw.on('data', (chunk: Buffer) => { controller.enqueue(new Uint8Array(chunk)) })
      raw.on('end', () => { if (!ended) { ended = true; controller.close() } })
      raw.on('error', (error: NodeJS.ErrnoException) => { if (!ended) { ended = true; controller.error(failed(error)) } })
      raw.on('close', () => { if (!ended) { ended = true; controller.close() } })
    },
    cancel () { ended = true; raw.destroy() }
  })
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => await new Promise<void>((resolve, reject) => { raw.write(chunk, (error) => { error == null ? resolve() : reject(failed(error)) }) }),
    close: async () => await new Promise<void>((resolve) => { raw.end(() => { resolve() }) }),
    abort: () => { raw.destroy() }
  })
  return {
    id: 'member-tcp',
    closed: new Promise<void>((resolve) => raw.once('close', () => { resolve() })),
    close: async () => { raw.destroy() },
    readable,
    writable,
    remoteAddress: raw.remoteAddress ?? '127.0.0.1',
    remotePort: raw.remotePort ?? 0,
    localAddress: raw.localAddress ?? '127.0.0.1',
    localPort: raw.localPort ?? 0,
    setNoDelay: async (on) => { raw.setNoDelay(on) },
    setKeepAlive: async (on, delay) => { raw.setKeepAlive(on, delay) },
    reset: async () => { raw.resetAndDestroy() }
  }
}

type Place = { readonly port: number, readonly scope?: string, readonly address?: string }
const hostOf = ({ scope, address }: Place): string => address ?? (scope === 'network' ? '0.0.0.0' : '127.0.0.1')

async function listen (place: Place): Promise<TcpServer> {
  let controller!: ReadableStreamDefaultController<TcpSocket>
  const connections = new ReadableStream<TcpSocket>({ start (c) { controller = c } })
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: false }, (raw) => { controller.enqueue(tcpSocket(raw)) })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => { reject(failed(error)) })
    server.listen(place.port, hostOf(place), resolve)
  })
  const at = server.address() as { address: string, port: number }
  return {
    id: 'member-server',
    closed: new Promise<void>((resolve) => server.once('close', () => { resolve() })),
    close: async () => { server.close() },
    connections,
    localAddress: at.address,
    localPort: at.port
  } as TcpServer
}

async function dial (opts: { host: string, port: number, localPort?: number, signal?: AbortSignal }): Promise<TcpSocket> {
  const raw = connect({ host: opts.host, port: opts.port, allowHalfOpen: true, ...(opts.localPort === undefined ? {} : { localPort: opts.localPort }) })
  opts.signal?.addEventListener('abort', () => { raw.destroy() }, { once: true })
  await new Promise<void>((resolve, reject) => {
    raw.once('connect', resolve)
    raw.once('error', (error: NodeJS.ErrnoException) => { reject(failed(error)) })
  })
  return tcpSocket(raw)
}

async function udpBind (place: Place & { readonly reuseAddress?: boolean }, grants: MemberGrants): Promise<UdpSocket> {
  const raw = createSocket({ type: 'udp4', reuseAddr: place.reuseAddress === true })
  await new Promise<void>((resolve, reject) => {
    raw.once('error', (error: NodeJS.ErrnoException) => { reject(failed(error)) })
    raw.bind(place.port, hostOf(place), resolve)
  })
  raw.setBroadcast(true)
  const at = raw.address()
  let controller!: ReadableStreamDefaultController<Datagram>
  const readable = new ReadableStream<Datagram>({ start (c) { controller = c } })
  let open = true
  raw.on('message', (data, from) => { if (open) controller.enqueue({ data: new Uint8Array(data), address: from.address, port: from.port, family: 'IPv4' }) })
  const writable = new WritableStream<Datagram>({
    write: async (datagram: Datagram & { ttl?: number }) => {
      if (datagram.ttl !== undefined) raw.setMulticastTTL(datagram.ttl)
      else raw.setMulticastTTL(1)
      const { address, port } = datagram
      const back = peer
      const elsewhere = back !== undefined && (back.address !== address || back.port !== port)
      if (elsewhere) raw.disconnect()
      const send = async (): Promise<void> => await new Promise<void>((resolve, reject) => {
        const done = (error: Error | null): void => { error == null ? resolve() : reject(error) }
        if (back === undefined || elsewhere) raw.send(datagram.data, port, address, done)
        else raw.send(datagram.data, done)
      })
      try {
        // The word on an earlier datagram comes in place of sending this one.
        await send().catch(async (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ECONNREFUSED') throw failed(error)
          refused()
          await send().catch(() => {})
        })
      } finally {
        if (elsewhere) await to(back)
      }
    }
  })
  /** Whom it is connected to, which is told of a closed port. */
  let peer: { readonly address: string, readonly port: number } | undefined
  let refusals!: ReadableStreamDefaultController<SendRefusal>
  const refused = (): void => { if (open && peer !== undefined) refusals.enqueue({ ...peer, code: 'unreachable', ...{ platformCode: 'ECONNREFUSED' } }) }
  raw.on('error', (error: NodeJS.ErrnoException) => { if (error.code === 'ECONNREFUSED') refused() })
  const to = async ({ address, port }: { readonly address: string, readonly port: number }): Promise<void> => { await new Promise<void>((resolve) => { raw.connect(port, address, resolve) }) }
  const member = (what: 'addMembership' | 'dropMembership') => async (group: string, options?: { address?: string }): Promise<void> => {
    if (grants.discovery === false) throw Object.assign(new Error('denied'), { code: 'denied' })
    // Without an address every real interface takes the group; loopback where there is no other.
    const all = Object.values(networkInterfaces()).flatMap((list) => list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address)
    for (const address of options?.address === undefined ? (all.length > 0 ? all : ['127.0.0.1']) : [options.address]) {
      try { raw[what](group, address) } catch (error) { throw failed(error as NodeJS.ErrnoException) }
    }
  }
  return {
    id: 'member-udp',
    closed: new Promise(() => {}),
    close: async () => { if (open) { open = false; raw.close() } },
    readable,
    writable,
    refusals: new ReadableStream<SendRefusal>({ start (c) { refusals = c } }),
    localAddress: at.address,
    localPort: at.port,
    droppedInbound: 0,
    droppedOutbound: 0,
    datagramTtl: true,
    joinGroup: member('addMembership'),
    leaveGroup: member('dropMembership'),
    connect: async (wanted: { address: string, port: number }) => {
      if (peer !== undefined) raw.disconnect()
      await to(peer = { address: wanted.address, port: wanted.port })
    },
    disconnect: async () => {
      if (peer !== undefined) raw.disconnect()
      peer = undefined
    }
  } as UdpSocket
}

export function memberNet (grants: MemberGrants = {}): SocketNet {
  return {
    connect: dial as unknown as SocketNet['connect'],
    listen: listen as unknown as SocketNet['listen'],
    udpBind: (async (place: Place) => await udpBind(place, grants)) as unknown as SocketNet['udpBind'],
    lookup: async ({ hostname }) => (await lookup(hostname, { all: true })).map(({ address, family }) => ({ address, family: family === 6 ? 'IPv6' as const : 'IPv4' as const })),
    ...{
      resolve: grants.realNames === true ? realResolve : fakeResolve,
      localAddresses: async () => Object.values(networkInterfaces()).flatMap((list) => list ?? []).map(({ address, family }) => ({ address, family }))
    }
  }
}
