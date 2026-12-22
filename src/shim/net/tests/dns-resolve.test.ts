// dns.resolve4, dns.resolve6 and dns.resolve (A and AAAA) over a stubbed orivon.net.lookup. What Node's resolver does
// is read from Node's own `dns` beside the shim where it needs no network: the arguments it refuses, and the names
// c-ares refuses before it asks a server. What an answer carries (`ttl: 0`, `ENODATA` for a name with no address of
// the family, `localhost` answered from the machine) was measured on Node 24.11.1 and is written down in the cases.

import nodeDns from 'node:dns'
import nodeDnsPromises from 'node:dns/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { LookupAddress } from '../../../contracts/handles.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const DUAL_STACK: readonly LookupAddress[] = [
  { address: '2001:db8::2', family: 'IPv6' },
  { address: '203.0.113.2', family: 'IPv4' },
  { address: '2001:db8::1', family: 'IPv6' },
  { address: '203.0.113.1', family: 'IPv4' }
]
const V4_ONLY: readonly LookupAddress[] = [{ address: '203.0.113.7', family: 'IPv4' }]

function installFakeOrivon (
  resolve: (hostname: string) => Promise<readonly LookupAddress[]>,
  grants: Array<{ capability: string }> = []
): { calls: string[] } {
  const calls: string[] = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: { lookup: async (opts: { hostname: string }) => { calls.push(opts.hostname); return await resolve(opts.hostname) } },
    app: { grants: async () => grants }
  } as unknown as Orivon
  return { calls }
}

/** An error as the browser's broker raises it. */
const brokerError = (code: string, platformCode?: string): Error => Object.assign(new Error('the browser said so'), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** The error a callback-form call ends with, and how many arguments the callback was given. */
async function failureOf (call: (callback: (...args: unknown[]) => void) => void): Promise<{ error: Error & Record<string, unknown>, argumentCount: number }> {
  return await new Promise((resolve, reject) => {
    call((...args: unknown[]) => { if (args[0] instanceof Error) resolve({ error: args[0] as Error & Record<string, unknown>, argumentCount: args.length }); else reject(new Error('the call succeeded')) })
  })
}

async function answerOf (call: (callback: (...args: unknown[]) => void) => void): Promise<{ answer: unknown, argumentCount: number }> {
  return await new Promise((resolve, reject) => {
    call((...args: unknown[]) => { if (args[0] === null) resolve({ answer: args[1], argumentCount: args.length }); else reject(args[0] as Error) })
  })
}

function thrownBy (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

describe('resolve4 and resolve6: the answer', () => {
  it('resolve4 gives the IPv4 addresses of the name as strings, in the resolver\'s order; resolve6 the IPv6 ones', async () => {
    installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    expect((await answerOf((cb) => { dns.resolve4('many.example', cb) })).answer).toEqual(['203.0.113.2', '203.0.113.1'])
    expect((await answerOf((cb) => { dns.resolve6('many.example', cb) })).answer).toEqual(['2001:db8::2', '2001:db8::1'])
  })

  it('calls back with two arguments on success and with the error alone on failure, as Node does', async () => {
    installFakeOrivon(async (host) => host === 'v4.example' ? V4_ONLY : [])
    const dns = await import('../dns.js')
    expect((await answerOf((cb) => { dns.resolve4('v4.example', cb) })).argumentCount).toBe(2)
    expect((await failureOf((cb) => { dns.resolve4('absent.example', cb) })).argumentCount).toBe(1)
  })

  it('calls back from the event loop, never before the call returns', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const order: string[] = []
    await new Promise<void>((resolve) => { dns.resolve4('v4.example', () => { order.push('callback'); resolve() }); order.push('returned') })
    expect(order).toEqual(['returned', 'callback'])
  })

  it('{ ttl: true } gives { address, ttl } objects with ttl 0, and { ttl: false } or none gives strings', async () => {
    installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    expect((await answerOf((cb) => { dns.resolve4('many.example', { ttl: true }, cb) })).answer).toEqual([
      { address: '203.0.113.2', ttl: 0 }, { address: '203.0.113.1', ttl: 0 }
    ])
    expect((await answerOf((cb) => { dns.resolve6('many.example', { ttl: true }, cb) })).answer).toEqual([
      { address: '2001:db8::2', ttl: 0 }, { address: '2001:db8::1', ttl: 0 }
    ])
    expect((await answerOf((cb) => { dns.resolve4('many.example', { ttl: false }, cb) })).answer).toEqual(['203.0.113.2', '203.0.113.1'])
    expect((await answerOf((cb) => { dns.resolve4('many.example', null as never, cb) })).answer).toEqual(['203.0.113.2', '203.0.113.1'])
    expect((await answerOf((cb) => { dns.resolve4('many.example', 5 as never, cb) })).answer).toEqual(['203.0.113.2', '203.0.113.1'])
  })

  it('asks the browser once, for the name as given, and not for a record type: one lookup answers both', async () => {
    const { calls } = installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    await dns.promises.resolve4('many.example')
    await dns.promises.resolve6('many.example')
    expect(calls).toEqual(['many.example', 'many.example'])
  })

  it('asks for a name written with its trailing dot as it asks for the name without, so the same grant answers it', async () => {
    const { calls } = installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    expect(await dns.promises.resolve4('v4.example.')).toEqual(['203.0.113.7'])
    expect(calls).toEqual(['v4.example'])
  })

  it('the promise forms answer the same, and resolve4 of dns.promises is the one dns/promises exports', async () => {
    installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    const dnsPromises = await import('../dns-promises.js')
    expect(dnsPromises.resolve4).toBe(dns.promises.resolve4)
    expect(dnsPromises.resolve6).toBe(dns.promises.resolve6)
    expect(await dnsPromises.resolve4('many.example')).toEqual(['203.0.113.2', '203.0.113.1'])
    expect(await dnsPromises.resolve6('many.example', { ttl: true })).toEqual([{ address: '2001:db8::2', ttl: 0 }, { address: '2001:db8::1', ttl: 0 }])
    expect(nodeDnsPromises.resolve4).toBe(nodeDns.promises.resolve4)
    expect(dns.resolve4).not.toBe(dns.promises.resolve4)
  })

  it('are named and measured as Node\'s are, and read off the default export of dns as functions', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const shown = (fn: (...args: never[]) => unknown): [string, number] => [fn.name, fn.length]
    expect(shown(dns.resolve4)).toEqual(shown(nodeDns.resolve4))
    expect(shown(dns.resolve6)).toEqual(shown(nodeDns.resolve6))
    expect(shown(dns.promises.resolve4)).toEqual(shown(nodeDnsPromises.resolve4))
    expect(shown(dns.promises.resolve6)).toEqual(shown(nodeDnsPromises.resolve6))
    expect(shown(dns.resolve as never)).toEqual(shown(nodeDns.resolve))
    expect(shown(dns.promises.resolve)).toEqual(shown(nodeDnsPromises.resolve))
    expect(dns.default.resolve4).toBe(dns.resolve4)
    expect(dns.default.promises.resolve6).toBe(dns.promises.resolve6)
  })
})

describe('resolve4 and resolve6: the failures are Node\'s resolver\'s', () => {
  it.each([
    ['resolve4', 'queryA'],
    ['resolve6', 'queryAaaa']
  ] as const)('%s of a name that resolves nowhere is ENOTFOUND, worded and carried as Node\'s: syscall %s and the hostname, with errno present and undefined', async (member, syscall) => {
    installFakeOrivon(async () => { throw brokerError('unreachable', 'ENOTFOUND') })
    const dns = await import('../dns.js')
    const { error, argumentCount } = await failureOf((cb) => { dns[member]('absent.example', cb) })
    expect(argumentCount).toBe(1)
    expect(error).toMatchObject({ name: 'Error', code: 'ENOTFOUND', syscall, hostname: 'absent.example', message: `${syscall} ENOTFOUND absent.example` })
    expect(Object.keys(error).slice(0, 4)).toEqual(['errno', 'code', 'syscall', 'hostname'])
    expect(error.errno).toBeUndefined()
    expect(String(error)).toBe(`Error: ${syscall} ENOTFOUND absent.example`)
    expect(error.orivonCode).toBe('unreachable')
  })

  it('an empty answer is ENOTFOUND as well, and an unreachable one with no platform code', async () => {
    installFakeOrivon(async () => [])
    const dns = await import('../dns.js')
    expect((await failureOf((cb) => { dns.resolve4('absent.example', cb) })).error.code).toBe('ENOTFOUND')
    installFakeOrivon(async () => { throw brokerError('unreachable') })
    expect((await failureOf((cb) => { dns.resolve4('absent.example', cb) })).error.code).toBe('ENOTFOUND')
  })

  it('a name with addresses but none of the family asked for is ENODATA', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const { error } = await failureOf((cb) => { dns.resolve6('v4.example', cb) })
    expect(error).toMatchObject({ code: 'ENODATA', syscall: 'queryAaaa', hostname: 'v4.example', message: 'queryAaaa ENODATA v4.example' })
    installFakeOrivon(async () => [{ address: '2001:db8::1', family: 'IPv6' }])
    expect((await failureOf((cb) => { dns.resolve4('v6.example', cb) })).error.code).toBe('ENODATA')
  })

  it.each([
    ['a timeout', brokerError('timeout'), 'ETIMEOUT'],
    ['a code of the resolver the browser names', brokerError('unreachable', 'ECONNREFUSED'), 'ECONNREFUSED'],
    ['a resolver that failed', brokerError('internal'), 'ESERVFAIL'],
    ['a limit reached', brokerError('limit'), 'ESERVFAIL']
  ] as const)('%s reads as the code Node\'s resolver gives', async (_label, failure, code) => {
    installFakeOrivon(async () => { throw failure })
    const dns = await import('../dns.js')
    const { error } = await failureOf((cb) => { dns.resolve4('broken.example', cb) })
    expect(error).toMatchObject({ code, syscall: 'queryA', hostname: 'broken.example', message: `queryA ${code} broken.example` })
    expect(error.orivonCode).toBe((failure as Error & { code: string }).code)
  })

  it('a refusal keeps the shim\'s denial behaviour: code denied, nothing disguised as a resolver code, the reason named for an https.connect-only app', async () => {
    installFakeOrivon(async () => { throw brokerError('denied') }, [{ capability: 'https.connect' }])
    const dns = await import('../dns.js')
    const { error } = await failureOf((cb) => { dns.resolve4('blocked.example', cb) })
    expect(error).toMatchObject({ name: 'Error', code: 'denied', orivonCode: 'denied', syscall: 'queryA', hostname: 'blocked.example' })
    expect(error.message).toMatch(/queryA denied blocked\.example/)
    expect(error.message).toMatch(/https\.connect does not authorise DNS lookup/)
    expect(error.message).toMatch(/tcp\.connect|udp\.send/)
  })

  it('a refusal reads generic when the app holds a network grant that did not name the host, through the promise form too', async () => {
    installFakeOrivon(async () => { throw brokerError('denied') }, [{ capability: 'tcp.connect' }])
    const dns = await import('../dns.js')
    const error = await dns.promises.resolve6('blocked.example').then(() => undefined, (failed: unknown) => failed as Error & { code: string })
    expect(error?.code).toBe('denied')
    expect(error?.message).not.toMatch(/https\.connect/)
    expect(error?.message).toMatch(/queryAaaa denied blocked\.example/)
  })

  it('the promise forms reject with the same error', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const error = await dns.promises.resolve6('v4.example').then(() => undefined, (failed: unknown) => failed as Error & { code: string })
    expect(error).toMatchObject({ code: 'ENODATA', syscall: 'queryAaaa', hostname: 'v4.example' })
  })
})

describe('resolve4 and resolve6: what is answered without asking the browser', () => {
  /** [name, resolve4's error code, resolve6's], measured on Node 24.11.1 where the name is no one's to resolve. */
  const refused: Array<[string, string, string]> = [
    ['127.0.0.1', 'ENOTFOUND', 'ENOTFOUND'],
    ['203.0.113.9', 'ENOTFOUND', 'ENOTFOUND'],
    ['::1', 'EBADNAME', 'EBADNAME'],
    ['2001:db8::1', 'EBADNAME', 'EBADNAME'],
    ['a..b', 'EBADNAME', 'EBADNAME'],
    ['.com', 'EBADNAME', 'EBADNAME'],
    ['example.com..', 'EBADNAME', 'EBADNAME'],
    ['a b', 'EBADNAME', 'EBADNAME'],
    [' example.com', 'EBADNAME', 'EBADNAME'],
    [`${'a'.repeat(64)}.com`, 'EBADNAME', 'EBADNAME'],
    ['a'.repeat(300), 'EBADNAME', 'EBADNAME'],
    ['.', 'ENODATA', 'ENODATA'],
    ['', 'ENODATA', 'ENODATA']
  ]

  it.each(refused)('%j fails %s for resolve4 and %s for resolve6, and no question reaches the browser', async (name, code4, code6) => {
    const { calls } = installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    expect((await failureOf((cb) => { dns.resolve4(name, cb) })).error.code).toBe(code4)
    expect((await failureOf((cb) => { dns.resolve6(name, cb) })).error.code).toBe(code6)
    expect(calls).toEqual([])
  })

  it('an empty name has no hostname on its error, as in Node, and "." keeps it', async () => {
    installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    const empty = (await failureOf((cb) => { dns.resolve4('', cb) })).error
    expect(empty.message).toBe('queryA ENODATA')
    expect('hostname' in empty).toBe(false)
    const dot = (await failureOf((cb) => { dns.resolve4('.', cb) })).error
    expect(dot).toMatchObject({ message: 'queryA ENODATA .', hostname: '.' })
  })

  it('the names c-ares refuses before it asks a server are refused with its code', async () => {
    installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    for (const name of ['a..b', '::1', 'a b', `${'a'.repeat(64)}.com`]) {
      const fromNode = await new Promise<string>((resolve) => { nodeDns.resolve4(name, (error) => { resolve(String(error?.code)) }) })
      expect((await failureOf((cb) => { dns.resolve4(name, cb) })).error.code, name).toBe(fromNode)
    }
  })

  it.each(['localhost', 'LOCALHOST', 'localhost.', 'app.localhost', 'a.b.localhost.'])('%s is loopback, 127.0.0.1 for resolve4 and ::1 for resolve6, with ttl 0, as Node answers it', async (name) => {
    const { calls } = installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    expect(await dns.promises.resolve4(name)).toEqual(['127.0.0.1'])
    expect(await dns.promises.resolve6(name)).toEqual(['::1'])
    expect(await dns.promises.resolve4(name, { ttl: true })).toEqual([{ address: '127.0.0.1', ttl: 0 }])
    expect(calls).toEqual([])
  })

  it('a name that only ends in localhost is asked for like any other', async () => {
    const { calls } = installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    await dns.promises.resolve4('notlocalhost')
    await dns.promises.resolve4('localhost.example')
    expect(calls).toEqual(['notlocalhost', 'localhost.example'])
  })
})

describe('resolve4 and resolve6: the arguments are checked as Node checks them', () => {
  const callbackCases: Array<[string, unknown[]]> = [
    ['no argument', []],
    ['a name that is not a string', [1, () => {}]],
    ['a null name', [null, () => {}]],
    ['no callback', ['x.example']],
    ['a callback that is a number', ['x.example', 1]],
    ['options and a callback that is a number', ['x.example', {}, 1]],
    ['a missing callback after options', ['x.example', { ttl: true }]]
  ]

  it.each(callbackCases)('%s throws Node\'s TypeError at the call', async (_label, args) => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    for (const member of ['resolve4', 'resolve6'] as const) {
      const expected = thrownBy(() => { (nodeDns[member] as (...rest: unknown[]) => unknown)(...args) })
      expect(expected?.code).toBe('ERR_INVALID_ARG_TYPE')
      expect(thrownBy(() => { (dns[member] as (...rest: unknown[]) => unknown)(...args) })).toEqual(expected)
    }
  })

  const promiseCases: Array<[string, unknown[]]> = [['no argument', []], ['a number', [1]], ['a null name', [null]], ['an object', [{}]]]

  it.each(promiseCases)('the promise forms throw Node\'s TypeError for %s at the call, not a rejection', async (_label, args) => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    for (const member of ['resolve4', 'resolve6'] as const) {
      const expected = thrownBy(() => { (nodeDnsPromises[member] as (...rest: unknown[]) => unknown)(...args) })
      expect(expected?.code).toBe('ERR_INVALID_ARG_TYPE')
      expect(thrownBy(() => { (dns.promises[member] as (...rest: unknown[]) => unknown)(...args) })).toEqual(expected)
    }
  })

  it('asks the browser nothing for a call it refuses', async () => {
    const { calls } = installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    expect(thrownBy(() => { (dns.resolve4 as (...rest: unknown[]) => unknown)('x.example') })).toBeDefined()
    expect(calls).toEqual([])
  })
})

describe('resolve: A and AAAA, and the names Node knows for the rest', () => {
  it('answers A by default, as resolve4 does, with the callback in the second place', async () => {
    installFakeOrivon(async () => DUAL_STACK)
    const dns = await import('../dns.js')
    expect((await answerOf((cb) => { dns.resolve('many.example', cb) })).answer).toEqual(['203.0.113.2', '203.0.113.1'])
    expect((await answerOf((cb) => { dns.resolve('many.example', 'A', cb) })).answer).toEqual(['203.0.113.2', '203.0.113.1'])
    expect((await answerOf((cb) => { dns.resolve('many.example', 'AAAA', cb) })).answer).toEqual(['2001:db8::2', '2001:db8::1'])
    expect(await dns.promises.resolve('many.example')).toEqual(['203.0.113.2', '203.0.113.1'])
    expect(await dns.promises.resolve('many.example', 'AAAA')).toEqual(['2001:db8::2', '2001:db8::1'])
  })

  it('fails as resolve4 and resolve6 fail', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    expect((await failureOf((cb) => { dns.resolve('v4.example', 'AAAA', cb) })).error).toMatchObject({ code: 'ENODATA', syscall: 'queryAaaa' })
    expect((await failureOf((cb) => { dns.resolve('a..b', cb) })).error).toMatchObject({ code: 'EBADNAME', syscall: 'queryA' })
  })

  it.each(['ANY', 'CAA', 'CNAME', 'MX', 'NAPTR', 'NS', 'PTR', 'SOA', 'SRV', 'TLSA', 'TXT'])('fails %s records, given no list, as a resolver whose server is not there fails them in Node, in the callback form and the promise form', async (type) => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const refused = new nodeDns.Resolver({ tries: 1, timeout: 500 })
    refused.setServers(['127.0.0.1:1'])
    const expected = (await failureOf((cb) => { refused.resolve('x.example', type, cb) })).error
    expect(expected.code).toBe('ECONNREFUSED')
    const fields = (error: Error & Record<string, unknown>): unknown => ({ message: error.message, code: error.code, syscall: error.syscall, hostname: error.hostname, errno: error.errno, own: Object.getOwnPropertyNames(error) })
    expect(fields((await failureOf((cb) => { dns.resolve('x.example', type, cb) })).error)).toEqual(fields(expected))
    const rejected = await dns.promises.resolve('x.example', type).then(() => undefined, (failed: unknown) => failed as Error & Record<string, unknown>)
    expect(fields(rejected as Error & Record<string, unknown>)).toEqual(fields(expected))
  })

  const cases: Array<[string, unknown[]]> = [
    ['no argument', []],
    ['a name that is not a string', [1, () => {}]],
    ['no record type and no callback', ['x.example']],
    ['a record type Node does not know', ['x.example', 'FOO', () => {}]],
    ['a lower-case record type', ['x.example', 'a', () => {}]],
    ['an empty record type', ['x.example', '', () => {}]],
    ['a record type that is a number', ['x.example', 1, () => {}]],
    ['a null record type', ['x.example', null, () => {}]],
    ['an object for the record type', ['x.example', {}, () => {}]],
    ['an undefined record type', ['x.example', undefined, () => {}]],
    ['a record type and no callback', ['x.example', 'A']]
  ]

  it.each(cases)('%s throws what Node throws at the call', async (_label, args) => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const expected = thrownBy(() => { (nodeDns.resolve as (...rest: unknown[]) => unknown)(...args) })
    expect(expected?.name).toBe('TypeError')
    expect(thrownBy(() => { (dns.resolve as (...rest: unknown[]) => unknown)(...args) })).toEqual(expected)
  })

  const promiseCases: Array<[string, unknown[]]> = [
    ['no argument', []],
    ['a name that is not a string', [1]],
    ['a record type Node does not know', ['x.example', 'FOO']],
    ['a record type that is a number', ['x.example', 1]],
    ['a null record type', ['x.example', null]]
  ]

  it.each(promiseCases)('the promise form with %s throws what Node throws, at the call', async (_label, args) => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const expected = thrownBy(() => { (nodeDnsPromises.resolve as (...rest: unknown[]) => unknown)(...args) })
    expect(expected?.name).toBe('TypeError')
    expect(thrownBy(() => { (dns.promises.resolve as (...rest: unknown[]) => unknown)(...args) })).toEqual(expected)
  })
})

describe('every member Node\'s dns has', () => {
  const MEMBERS = ['Resolver', 'getServers', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTlsa', 'resolveTxt', 'reverse', 'setServers']

  it('is a function of the name and the number of parameters Node gives it, on dns and on dns.promises', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const shape = (value: unknown): unknown => ({ type: typeof value, name: (value as { name?: string }).name, length: (value as { length?: number }).length })
    for (const name of MEMBERS) {
      expect(shape((dns.default as unknown as Record<string, unknown>)[name]), `dns.${name}`).toEqual(shape((nodeDns as unknown as Record<string, unknown>)[name]))
      expect(shape((dns.promises as unknown as Record<string, unknown>)[name]), `dns.promises.${name}`).toEqual(shape((nodeDnsPromises as unknown as Record<string, unknown>)[name]))
    }
  })

  it('leaves a name that is no member of Node\'s dns refused by name when it is called', async () => {
    installFakeOrivon(async () => V4_ONLY)
    const dns = await import('../dns.js')
    const { OrivonShimError } = await import('../../errors.js')
    expect(() => (dns.default as unknown as Record<string, () => unknown>).resolveHttps!()).toThrow(OrivonShimError)
    expect(() => (dns.promises as unknown as Record<string, () => unknown>).resolveHttps!()).toThrow(OrivonShimError)
  })
})
