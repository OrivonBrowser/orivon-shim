// `dns.lookupService`: the host name is the first PTR answer of a server the app set (the browser has no system resolver
// to ask), the service name comes from a fixed table of the common TCP ports, and the calls fail at the argument as
// Node's do. Node's own call answers from the system's hosts and services files, so what is compared with it is only what
// every system gives the same: the port names of the core services, and the errors.

import nodeDns from 'node:dns'
import nodeDnsPromises from 'node:dns/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { startDnsServer } from '../../tests/support/dns-test-server.js'
import type { Handler, TestDnsServer } from '../../tests/support/dns-test-server.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'
import dns, { promises } from '../dns.js'
import { isDenial } from '../dns-client.js'
import { serviceName } from '../dns-services.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const servers: TestDnsServer[] = []

beforeEach(() => {
  ;(globalThis as GlobalWithOrivon).orivon = { net: { udpBind: bindViaRealUdp(), lookup: async () => [] }, app: { grants: async () => [] } } as unknown as Orivon
})

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  dns.setServers([])
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

const NAMES: Handler = (question) => {
  switch (question.name) {
    case '1.0.0.10.in-addr.arpa': return { answers: [{ type: 'PTR', name: question.name, ttl: 5, data: 'first.test' }, { type: 'PTR', name: question.name, ttl: 5, data: 'second.test' }] }
    case '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa': return { answers: [{ type: 'PTR', name: question.name, ttl: 5, data: 'v6.test' }] }
    case '2.0.0.10.in-addr.arpa': return {}
    default: return { rcode: 3 }
  }
}

async function pointAtServer (): Promise<TestDnsServer> {
  const server = await startDnsServer(NAMES)
  servers.push(server)
  dns.setServers([`127.0.0.1:${String(server.port)}`])
  return server
}

function viaCallback (...args: unknown[]): Promise<{ error: unknown, hostname?: unknown, service?: unknown }> {
  return new Promise((resolve) => {
    dns.lookupService(...(args as [string, number, (...rest: unknown[]) => void]), (error: unknown, hostname?: unknown, service?: unknown) => { resolve({ error, hostname, service }) })
  })
}

describe('lookupService', () => {
  it('gives the first PTR name of the address and the service of the port, in both forms', async () => {
    const server = await pointAtServer()
    expect(await viaCallback('10.0.0.1', 80)).toEqual({ error: null, hostname: 'first.test', service: 'http' })
    expect(await promises.lookupService('10.0.0.1', 443)).toEqual({ hostname: 'first.test', service: 'https' })
    expect(await promises.lookupService('2001:db8::1', 22)).toEqual({ hostname: 'v6.test', service: 'ssh' })
    expect(server.asked.map((asked) => asked.name)).toEqual(['1.0.0.10.in-addr.arpa', '1.0.0.10.in-addr.arpa', '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa'])
  })

  it('names a port the table lacks by its number, as a system whose services file lacks it does', async () => {
    await pointAtServer()
    expect(await promises.lookupService('10.0.0.1', 54321)).toEqual({ hostname: 'first.test', service: '54321' })
    expect(await promises.lookupService('10.0.0.1', 0)).toEqual({ hostname: 'first.test', service: '0' })
  })

  it('fails getnameinfo for an address with no name, an address the server does not know, and a resolver with no server', async () => {
    expect(await promises.lookupService('10.0.0.1', 80).catch((error: unknown) => error)).toMatchObject({ code: 'ENOTFOUND', syscall: 'getnameinfo', hostname: '10.0.0.1', message: 'getnameinfo ENOTFOUND 10.0.0.1', errno: -3008 })
    await pointAtServer()
    expect(await promises.lookupService('10.0.0.2', 80).catch((error: unknown) => error)).toMatchObject({ code: 'ENOTFOUND', syscall: 'getnameinfo', hostname: '10.0.0.2' })
    expect(await viaCallback('10.0.0.9', 80)).toMatchObject({ error: { code: 'ENOTFOUND', syscall: 'getnameinfo', hostname: '10.0.0.9' } })
  })

  const calls: unknown[][] = [[], ['10.0.0.1'], ['10.0.0.1', 80], ['x', 80, () => {}], [5, 80, () => {}], ['10.0.0.1', 'x', () => {}], ['10.0.0.1', -1, () => {}], ['10.0.0.1', 65536, () => {}], ['10.0.0.1', 1.5, () => {}], ['10.0.0.1', 80, 'x'], ['10.0.0.1', 80, () => {}, 1]]

  it.each(calls)('fails the call lookupService(%j) as Node does', (...args) => {
    const outcome = (run: () => unknown): unknown => {
      try { run(); return 'returned' } catch (error) { const failed = error as Error & { code?: string }; return { name: failed.name, code: failed.code, message: failed.message } }
    }
    expect(outcome(() => (dns.lookupService as (...rest: unknown[]) => unknown)(...args))).toEqual(outcome(() => (nodeDns.lookupService as (...rest: unknown[]) => unknown)(...args)))
  })

  const promiseCalls: unknown[][] = [[], ['10.0.0.1'], ['x', 80], [5, 80], ['10.0.0.1', 'x'], ['10.0.0.1', -1], ['10.0.0.1', 65536], ['10.0.0.1', 80, 1]]

  it.each(promiseCalls)('fails the promise call lookupService(%j) as Node does', async (...args) => {
    const outcome = async (run: () => unknown): Promise<unknown> => {
      try { await run(); return 'resolved' } catch (error) { const failed = error as Error & { code?: string }; return { name: failed.name, code: failed.code, message: failed.message } }
    }
    expect(await outcome(() => (promises.lookupService as (...rest: unknown[]) => unknown)(...args))).toEqual(await outcome(() => (nodeDnsPromises.lookupService as (...rest: unknown[]) => unknown)(...args)))
  })
})

describe('lookupService when the site\'s permissions refuse the DNS client a socket', () => {
  const refused = (): Error => Object.assign(new Error('no grant'), { name: 'OrivonError', code: 'denied' })

  const denyBinds = (): void => {
    ;(globalThis as GlobalWithOrivon).orivon = { net: { udpBind: async () => { throw refused() }, lookup: async () => [] }, app: { grants: async () => [] } } as unknown as Orivon
    dns.setServers(['127.0.0.1:53'])
  }

  it('fails the callback form as the denial, not as getnameinfo EAI_FAIL', async () => {
    denyBinds()
    const { error } = await viaCallback('10.0.0.1', 80)
    expect(error).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'bind' })
    expect((error as Error).message).toMatch(/^bind EACCES/)
  })

  it('fails the promise form as the denial, not as getnameinfo EAI_FAIL', async () => {
    denyBinds()
    const error = await promises.lookupService('10.0.0.1', 80).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'EACCES', orivonCode: 'denied', syscall: 'bind' })
    expect((error as Error).message).toMatch(/^bind EACCES/)
  })

  it('reads a denial by its orivonCode or by its code', () => {
    expect(isDenial(Object.assign(new Error('x'), { orivonCode: 'denied', code: 'EACCES' }))).toBe(true)
    expect(isDenial(Object.assign(new Error('x'), { code: 'denied' }))).toBe(true)
    expect(isDenial(Object.assign(new Error('x'), { code: 'ETIMEOUT' }))).toBe(false)
    expect(isDenial('denied')).toBe(false)
    expect(isDenial(null)).toBe(false)
  })
})

describe('the service table', () => {
  it.each([[21, 'ftp'], [22, 'ssh'], [25, 'smtp'], [53, 'domain'], [80, 'http'], [110, 'pop3'], [443, 'https'], [993, 'imaps'], [995, 'pop3s']])('names port %i %s as every system does', async (port, name) => {
    expect(serviceName(port)).toBe(name)
    const node = await nodeDnsPromises.lookupService('127.0.0.1', port).catch(() => undefined)
    // A machine whose services file lacks the entry answers with the number; one that has it agrees.
    if (node !== undefined && node.service !== String(port)) expect(node.service).toBe(name)
  })
})
