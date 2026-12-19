// What the DNS client does when the site's permissions refuse what it asks of the browser: a datagram the browser drops
// and reports on the socket's `refusals` (never as a failed write), a bind of every interface, and the connection for a
// truncated answer. Each is the site's own limit and not the server's, so the call fails at once as the refusal says
// (`EACCES`, `orivonCode: 'denied'`, naming the permission), and no other server is asked.

import dnsPacket from 'dns-packet'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { Datagram, SendRefusal, UdpSocket } from '../../../contracts/handles.js'
import { startDnsServer } from '../../tests/support/dns-test-server.js'
import type { TestDnsServer } from '../../tests/support/dns-test-server.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'
import dns, { Resolver, promises } from '../dns.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

interface Denied extends Error { code?: string, errno?: number, syscall?: string, address?: string, port?: number, orivonCode?: string }

const denial = (): Error => Object.assign(new Error('not authorised'), { name: 'OrivonError', code: 'denied' })

const servers: TestDnsServer[] = []

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  dns.setServers([])
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

function install (net: Record<string, unknown>): void {
  ;(globalThis as GlobalWithOrivon).orivon = { net: { lookup: async () => [], ...net }, app: { grants: async () => [] } } as unknown as Orivon
}

/** A UDP socket whose writes the broker accepts, and reports as refused on `refusals` when `refuses` says so. */
function socketRefusing (refuses: (datagram: Datagram) => boolean, sent: Datagram[]): UdpSocket {
  let reported!: ReadableStreamDefaultController<SendRefusal>
  const refusals = new ReadableStream<SendRefusal>({ start (controller) { reported = controller } })
  return {
    id: 'refusing-udp-socket',
    closed: new Promise(() => {}),
    close: async () => {},
    readable: new ReadableStream<Datagram>({ start () {} }),
    writable: new WritableStream<Datagram>({
      write (datagram) {
        sent.push(datagram)
        if (refuses(datagram)) reported.enqueue({ address: datagram.address, port: datagram.port, code: 'denied' })
      }
    }),
    localAddress: '0.0.0.0',
    localPort: 40000,
    droppedInbound: 0,
    droppedOutbound: 0,
    refusals
  }
}

/** What a call hands its callback as the error, whole (the errors of a refusal carry `orivonCode`). */
async function failureOf (resolver: unknown, method: string, ...args: unknown[]): Promise<Denied> {
  return await new Promise((resolve, reject) => {
    ;(resolver as Record<string, (...rest: unknown[]) => void>)[method]!(...args, (error: Denied | null) => {
      if (error === null) reject(new Error('the call succeeded')); else resolve(error)
    })
  })
}

describe('a datagram the browser refuses to send', () => {
  const refusingFirst = (sent: Datagram[]): void => {
    install({ udpBind: async () => socketRefusing((datagram) => datagram.address === '9.9.9.9', sent) })
  }

  it('fails the call at once as a denial naming net.udp.send and the server, and asks no other server', async () => {
    const sent: Datagram[] = []
    refusingFirst(sent)
    const resolver = new Resolver({ timeout: 400, tries: 2 })
    resolver.setServers(['9.9.9.9', '8.8.8.8'])
    const started = Date.now()
    const error = await failureOf(resolver, 'resolveMx', 'x.test')
    expect(error).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'send', address: '9.9.9.9', port: 53 })
    expect(error.message).toMatch(/^send EACCES 9\.9\.9\.9:53 - /)
    expect(error.message).toContain('9.9.9.9:53 in the hosts of net.udp.send')
    expect(Date.now() - started).toBeLessThan(300)
    expect(sent.map((datagram) => `${datagram.address}:${String(datagram.port)}`)).toEqual(['9.9.9.9:53'])
  })

  it('fails every call of the promise form and of lookupService the same way', async () => {
    const sent: Datagram[] = []
    refusingFirst(sent)
    const resolver = new promises.Resolver({ timeout: 400, tries: 1 })
    resolver.setServers(['9.9.9.9:5353', '8.8.8.8'])
    const first = await (resolver as unknown as { resolveTxt: (name: string) => Promise<unknown> }).resolveTxt('x.test').catch((error: unknown) => error) as Denied
    expect(first).toMatchObject({ code: 'EACCES', orivonCode: 'denied', port: 5353 })
    expect(first.message).toContain('9.9.9.9:5353 in the hosts of net.udp.send')
    dns.setServers(['9.9.9.9'])
    expect(await promises.lookupService('10.0.0.1', 80).catch((error: unknown) => error)).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'send' })
  })

  it('leaves a server whose datagrams are sent to its own answer', async () => {
    install({ udpBind: bindViaRealUdp() })
    const real = await startDnsServer(() => ({ answers: [{ type: 'MX', name: 'x.test', ttl: 5, data: { preference: 1, exchange: 'mx.test' } }] }))
    servers.push(real)
    const resolver = new Resolver({ timeout: 400, tries: 1 })
    resolver.setServers([`127.0.0.1:${String(real.port)}`])
    const answer = await new Promise((resolve) => { resolver.resolveMx('x.test', (error: unknown, records: unknown) => { resolve(error ?? records) }) })
    expect(answer).toEqual([{ priority: 1, exchange: 'mx.test', type: 'MX' }])
  })
})

describe('a bind of every interface the browser refuses', () => {
  const scopes: string[] = []
  beforeEach(() => { scopes.length = 0 })

  /** The browser refuses a socket on every interface and would give one on this device only. */
  const grantLocalOnly = (): void => {
    install({
      udpBind: async (options: { scope: string }) => {
        scopes.push(options.scope)
        if (options.scope === 'network') throw denial()
        return socketRefusing(() => false, [])
      }
    })
  }

  it('reaches the caller as a denial for a server beyond this device, with one bind and no socket on loopback', async () => {
    grantLocalOnly()
    const resolver = new Resolver({ timeout: 250, tries: 1 })
    resolver.setServers(['1.1.1.1'])
    const error = await failureOf(resolver, 'resolveMx', 'x.test')
    expect(error).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'bind' })
    expect(error.message).toMatch(/^bind EACCES/)
    expect(error.message).toContain('net.udp.bind.network')
    expect(scopes).toEqual(['network'])
  })

  it('does not reach a server beyond this device through a socket on loopback in the next call either', async () => {
    grantLocalOnly()
    const resolver = new Resolver({ timeout: 250, tries: 1 })
    resolver.setServers(['1.1.1.1', '8.8.8.8'])
    await failureOf(resolver, 'resolveMx', 'x.test')
    await failureOf(resolver, 'resolveMx', 'x.test')
    expect(scopes).toEqual(['network', 'network'])
  })

  it('binds a socket on this device alone for a server on this device, and that is enough', async () => {
    const real = await startDnsServer(() => ({ answers: [{ type: 'MX', name: 'x.test', ttl: 5, data: { preference: 1, exchange: 'mx.test' } }] }))
    servers.push(real)
    const bind = bindViaRealUdp()
    install({ udpBind: async (options: { port: number, scope: string }) => { scopes.push(options.scope); return await bind(options as { port: number, scope: 'local' | 'network' }) } })
    const resolver = new Resolver({ timeout: 400, tries: 1 })
    resolver.setServers([`127.0.0.1:${String(real.port)}`])
    const answer = await new Promise((resolve) => { resolver.resolveMx('x.test', (error: unknown, records: unknown) => { resolve(error ?? records) }) })
    expect(answer).toEqual([{ priority: 1, exchange: 'mx.test', type: 'MX' }])
    expect(scopes).toEqual(['local'])
  })
})

describe('a connection the browser refuses for a truncated answer', () => {
  it('fails the call as a denial with one connection tried, and asks no next server', async () => {
    let connects = 0
    install({ udpBind: bindViaRealUdp(), connect: async () => { connects++; throw denial() } })
    const truncated = (): { flags: number, answers: [] } => ({ flags: dnsPacket.TRUNCATED_RESPONSE, answers: [] })
    const first = await startDnsServer(truncated)
    const second = await startDnsServer(truncated)
    servers.push(first, second)
    const resolver = new Resolver({ timeout: 400, tries: 2 })
    resolver.setServers([`127.0.0.1:${String(first.port)}`, `127.0.0.1:${String(second.port)}`])
    const error = await failureOf(resolver, 'resolveMx', 'x.test')
    expect(error).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'connect', address: '127.0.0.1', port: first.port })
    expect(error.message).toContain(`127.0.0.1:${String(first.port)} in the hosts of net.tcp.connect`)
    expect(connects).toBe(1)
    expect(first.asked.map((asked) => asked.protocol)).toEqual(['udp'])
    expect(second.asked).toEqual([])
  })
})
