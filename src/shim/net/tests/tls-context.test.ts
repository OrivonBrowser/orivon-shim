// net/tls-context.ts: createSecureContext, SecureContext, convertALPNProtocols, getCiphers and the defaults, each held
// beside Node's own `node:tls` (the Node this suite runs on), and what tls.connect does with a context.

import nodeTls from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { certificatesIn, pemOf } from '../tls-pem.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'
import { nodeVersion } from '../../node-builtin-exports.generated.json'
import type { Orivon } from '../../../contracts/capability-api.js'

type TlsModule = typeof import('../tls.js')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** Node's `tls`, with the two members `@types/node` does not declare. */
const node = nodeTls as typeof nodeTls & {
  SecureContext: new (...args: unknown[]) => unknown
  convertALPNProtocols: (protocols: unknown, out: { ALPNProtocols?: unknown }) => void
}

/** Node 24.11.1's own answers are what the shim copies; on another Node a comparison would measure the Node. */
const sameNode = process.versions.node === nodeVersion

async function tlsModule (): Promise<TlsModule> {
  return await import('../tls.js')
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

interface Outcome { returned?: unknown, threw?: { name: string, code: unknown, message: string } }

/** What a call did: its result as `show` reads it, or the error's name, code and message. */
function outcome (call: () => unknown, show: (value: unknown) => unknown = () => 'returned'): Outcome {
  try {
    return { returned: show(call()) }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: unknown, message: string }
    return { threw: { name, code, message } }
  }
}

/** An empty revocation list from a CA made for this file. */
const CRL = `-----BEGIN X509 CRL-----
MIGdMEQwCgYIKoZIzj0EAwIwFjEUMBIGA1UEAwwLY3JsLXRlc3QtY2EXDTI2MTIy
MjA2MTgzM1oYDzIxMjYxMTI4MDYxODMzWjAKBggqhkjOPQQDAgNJADBGAiEAxddL
ugbCaciNd18DsnQJmbnK4ENQnadXziVZDy+Wuv0CIQDsWiZU4NLMVaUDztXPGeRm
EdXLHvS9qouxobhOEyQ9Rg==
-----END X509 CRL-----
`

describe('createSecureContext checks its options as Node does', () => {
  const TICKET_KEYS = [Buffer.alloc(47), Buffer.alloc(48)]
  const OPTIONS: Array<[string, unknown]> = [
    ['no options', undefined],
    ['null', null],
    ['0', 0],
    ['a string', 'x'],
    ['a number', 5],
    ['an array', []],
    ['empty options', {}],
    ['a bad minVersion', { minVersion: 'TLSv9' }],
    ['a bad maxVersion', { maxVersion: 'x' }],
    ['a numeric minVersion', { minVersion: 5 }],
    ['TLSv1.3 for both', { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }],
    ['a secureProtocol and a minVersion', { secureProtocol: 'TLSv1_2_method', minVersion: 'TLSv1.2' }],
    ['a secureProtocol and a maxVersion', { secureProtocol: 'TLSv1_2_method', maxVersion: 'TLSv1.2' }],
    ['an unknown secureProtocol', { secureProtocol: 'bogus' }],
    ['TLSv1_3_method, which OpenSSL has no method for', { secureProtocol: 'TLSv1_3_method' }],
    ['SSLv3_method', { secureProtocol: 'SSLv3_method' }],
    ['SSLv2_method', { secureProtocol: 'SSLv2_method' }],
    ['an empty secureProtocol', { secureProtocol: '' }],
    ['a secureProtocol that is not a string', { secureProtocol: 5 }],
    ['a string secureOptions', { secureOptions: 'x' }],
    ['a fractional secureOptions', { secureOptions: 1.5 }],
    ['a secureOptions of 0', { secureOptions: 0 }],
    ['a secureOptions out of the safe range', { secureOptions: 2 ** 60 }],
    ['honorCipherOrder', { honorCipherOrder: true }],
    ['a ciphers that is a number', { ciphers: 5 }],
    ['ciphers that names nothing', { ciphers: ':' }],
    ['ciphers null', { ciphers: null }],
    ['ciphers of TLS 1.3 suites only', { ciphers: 'TLS_AES_256_GCM_SHA384' }],
    ['a ca that is a number', { ca: 5 }],
    ['a ca array holding a number', { ca: [5] }],
    ['a ca that is no PEM', { ca: 'garbage' }],
    ['an empty ca', { ca: '' }],
    ['a ca array that is empty', { ca: [] }],
    ['a cert that is a number', { cert: 5 }],
    ['a cert array holding a number', { cert: [5] }],
    ['a key that is a number', { key: 5 }],
    ['a key that is one object', { key: { pem: 'x' } }],
    ['a key array of objects with a passphrase that is a number', { key: [{ pem: 'x', passphrase: 5 }] }],
    ['a passphrase that is a number', { key: 'x', passphrase: 5 }],
    ['a pfx that is a number', { pfx: 5 }],
    ['a crl that is a number', { crl: 5 }],
    ['an ecdhCurve that is a number', { ecdhCurve: 5 }],
    ['an ecdhCurve that is null', { ecdhCurve: null }],
    ['two curves', { ecdhCurve: 'prime256v1:secp384r1' }],
    ['a dhparam that is a number', { dhparam: 5 }],
    ['dhparam auto', { dhparam: 'auto' }],
    ['a sigalgs that is a number', { sigalgs: 5 }],
    ['an empty sigalgs', { sigalgs: '' }],
    ['a valid sigalgs', { sigalgs: 'ECDSA+SHA256' }],
    ['a sessionIdContext that is a number', { sessionIdContext: 5 }],
    ['a sessionTimeout that is a string', { sessionTimeout: 'x' }],
    ['a negative sessionTimeout', { sessionTimeout: -1 }],
    ['a fractional sessionTimeout', { sessionTimeout: 1.5 }],
    ['a sessionTimeout of 0', { sessionTimeout: 0 }],
    ['ticketKeys that is a string', { ticketKeys: 'x' }],
    ['ticketKeys of 47 bytes', { ticketKeys: TICKET_KEYS[0] }],
    ['ticketKeys of 48 bytes', { ticketKeys: TICKET_KEYS[1] }],
    ['a clientCertEngine that is a number', { clientCertEngine: 5 }],
    ['a privateKeyIdentifier with no engine', { privateKeyIdentifier: 'x' }],
    ['a privateKeyIdentifier that is a number', { privateKeyIdentifier: 5, privateKeyEngine: 'e' }],
    ['a privateKeyEngine that is a number', { privateKeyIdentifier: 'x', privateKeyEngine: 5 }],
    ['allowPartialTrustChain', { allowPartialTrustChain: true }]
  ]

  it.skipIf(!sameNode).each(OPTIONS)('%s: throws or returns what Node does', async (_label, options) => {
    const { createSecureContext } = await tlsModule()
    expect(outcome(() => createSecureContext(options))).toEqual(outcome(() => nodeTls.createSecureContext(options as never)))
  })

  it('reads a default Node reads from the tls module when the option is absent, and not when it is given', async () => {
    const tls = await tlsModule()
    const module = tls.default as unknown as Record<string, unknown>
    const kept = { ciphers: module.DEFAULT_CIPHERS, curve: module.DEFAULT_ECDH_CURVE }
    try {
      module.DEFAULT_CIPHERS = 5
      expect(() => tls.createSecureContext({})).toThrow(/"options.ciphers" property must be of type string/)
      expect(() => tls.createSecureContext({ ciphers: 'HIGH' })).not.toThrow()
      module.DEFAULT_CIPHERS = kept.ciphers
      module.DEFAULT_ECDH_CURVE = 5
      expect(() => tls.createSecureContext({})).toThrow(/"options.ecdhCurve" property must be of type string/)
      module.DEFAULT_ECDH_CURVE = ''
      expect(() => tls.createSecureContext({})).not.toThrow()
    } finally {
      module.DEFAULT_CIPHERS = kept.ciphers
      module.DEFAULT_ECDH_CURVE = kept.curve
    }
  })

  it('refuses an OpenSSL engine as a build of Node with no engine support does', async () => {
    const { createSecureContext } = await tlsModule()
    for (const options of [{ clientCertEngine: 'e' }, { privateKeyIdentifier: 'k', privateKeyEngine: 'e' }]) {
      expect(outcome(() => createSecureContext(options))).toEqual({ threw: { name: 'Error', code: 'ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED', message: 'Custom engines not supported by this OpenSSL' } })
    }
  })

  it('refuses a privateKeyIdentifier beside a key as Node does once the key is read (the key itself is not parsed here)', async () => {
    const { createSecureContext } = await tlsModule()
    expect(outcome(() => createSecureContext({ privateKeyIdentifier: 'x', privateKeyEngine: 'e', key: 'k' }))).toEqual({
      threw: { name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE', message: "The property 'options.privateKeyIdentifier' is invalid. Received 'x'" }
    })
  })

  it('refuses key material OpenSSL does not read at once, as Node does', async () => {
    const { createSecureContext } = await tlsModule()
    for (const options of [{ cert: 'garbage' }, { key: 'garbage' }, { pfx: Buffer.from('x') }, { ciphers: 'garbage' }, { ecdhCurve: 'bogus' }]) {
      expect(() => createSecureContext(options), JSON.stringify(Object.keys(options))).toThrow()
      expect(() => nodeTls.createSecureContext(options as never), JSON.stringify(Object.keys(options))).toThrow()
    }
  })
})

describe('SecureContext has Node\'s shape', () => {
  it('is an instance of SecureContext holding one `context`, that is itself a SecureContext', async () => {
    const { createSecureContext, SecureContext } = await tlsModule()
    const context = createSecureContext({})
    expect(context).toBeInstanceOf(SecureContext)
    expect(Object.keys(context)).toEqual(['context'])
    expect(context.context.constructor.name).toBe('SecureContext')
    expect(context.constructor.name).toBe('SecureContext')
    expect(JSON.stringify(context)).toBe('{"context":{}}')
    expect(createSecureContext({}).context).not.toBe(context.context)
    expect([SecureContext.name, SecureContext.length, createSecureContext.length]).toEqual([node.SecureContext.name, node.SecureContext.length, nodeTls.createSecureContext.length])
  })

  it('is built with or without `new`', async () => {
    const { SecureContext } = await tlsModule()
    const called = (SecureContext as unknown as (...args: unknown[]) => InstanceType<typeof SecureContext>)()
    expect(called).toBeInstanceOf(SecureContext)
    expect(new SecureContext()).toBeInstanceOf(SecureContext)
    expect(called.context).not.toBe(new SecureContext().context)
  })

  const ARGS: Array<[string, unknown[]]> = [
    ['no arguments', []],
    ['TLSv1_2_method', ['TLSv1_2_method']],
    ['TLSv1_1_method', ['TLSv1_1_method']],
    ['TLSv1_method', ['TLSv1_method']],
    ['TLS_method', ['TLS_method']],
    ['TLS_client_method', ['TLS_client_method']],
    ['SSLv23_method', ['SSLv23_method']],
    ['minVersion and maxVersion', [undefined, undefined, 'TLSv1.3', 'TLSv1.3']],
    ['minVersion alone', [undefined, undefined, 'TLSv1', undefined]],
    ['null versions', [undefined, undefined, null, null]],
    ['a minimum above the maximum', [undefined, undefined, 'TLSv1.3', 'TLSv1.2']],
    ['a secureProtocol and a minVersion', ['TLSv1_2_method', 0, 'TLSv1']],
    ['a secureProtocol and null versions', ['TLSv1_2_method', 0, null, null]],
    ['a secureProtocol that is a number', [5]],
    ['a secureProtocol that is an object', [{}]],
    ['a string secureOptions', [undefined, 'x']],
    ['a numeric secureOptions', [undefined, 5]]
  ]

  it.skipIf(!sameNode).each(ARGS)('%s: reads the versions back, or throws, as Node\'s does', async (_label, args) => {
    const { SecureContext } = await tlsModule()
    const read = (context: unknown): unknown => {
      const { context: native } = context as { context: { getMinProto: () => number, getMaxProto: () => number } }
      return [native.getMinProto(), native.getMaxProto()]
    }
    expect(outcome(() => new SecureContext(...args), read)).toEqual(outcome(() => new node.SecureContext(...args), read))
  })

  it('has the methods an app configures a context with, which answer as Node\'s do', async () => {
    const { createSecureContext } = await tlsModule()
    const { context } = createSecureContext({})
    expect(context.getMinProto()).toBe(0x0303)
    expect(context.getMaxProto()).toBe(0x0304)
    expect([context.setMinProto(0x0304), context.getMinProto(), context.setMaxProto(0x0304), context.getMaxProto()]).toEqual([undefined, 0x0304, undefined, 0x0304])
    for (const method of ['init', 'setKey', 'setCert', 'addCACert', 'addRootCerts', 'loadPKCS12', 'setCiphers', 'setCipherSuites', 'setSigalgs', 'setECDHCurve', 'setDHParam', 'setOptions', 'setSessionIdContext', 'setSessionTimeout', 'setTicketKeys', 'setAllowPartialTrustChain', 'addCRL', 'close'] as const) {
      expect(typeof context[method]).toBe('function')
    }
  })
})

describe('convertALPNProtocols', () => {
  const CASES: Array<[string, unknown]> = [
    ['two names', ['h2', 'http/1.1']],
    ['no names', []],
    ['a Buffer', Buffer.from([2, 104, 50])],
    ['a Uint8Array', new Uint8Array([2, 104, 50])],
    ['a DataView', new DataView(new ArrayBuffer(4))],
    ['a Uint16Array', new Uint16Array([1, 2])],
    ['a string', 'h2'],
    ['undefined', undefined],
    ['null', null],
    ['an array of Buffers', [Buffer.from('h2')]],
    ['an array of ArrayBuffers', [new ArrayBuffer(3)]],
    ['an array of SharedArrayBuffers', [new SharedArrayBuffer(3)]],
    ['a SharedArrayBuffer of 255 bytes', [new SharedArrayBuffer(255)]],
    ['a SharedArrayBuffer of 256 bytes', [new SharedArrayBuffer(256)]],
    ['an array of numbers', [5]],
    ['a name of 256 bytes', ['a'.repeat(256)]],
    ['a name of 255 bytes', ['a'.repeat(255)]],
    ['a name of two bytes in one letter', ['é']],
    ['an array with a hole', ['a', , 'b']],
    ['an array holding undefined', [undefined]],
    ['an object', {}]
  ]

  it.skipIf(!sameNode).each(CASES)('%s: sets what Node sets', async (_label, protocols) => {
    const { convertALPNProtocols } = await tlsModule()
    const run = (convert: (protocols: unknown, out: { ALPNProtocols?: unknown }) => unknown): Outcome => {
      const out: { ALPNProtocols?: unknown } = {}
      return outcome(() => convert(protocols, out), () => ({ ...out, ALPNProtocols: out.ALPNProtocols === undefined ? undefined : Array.from(out.ALPNProtocols as Uint8Array) }))
    }
    expect(run(convertALPNProtocols)).toEqual(run(node.convertALPNProtocols))
  })

  it('measures a SharedArrayBuffer entry as it does an ArrayBuffer one, and refuses both in the write, as Node does', async () => {
    const { convertALPNProtocols } = await tlsModule()
    for (const entry of [new ArrayBuffer(3), new SharedArrayBuffer(3)]) {
      expect(() => convertALPNProtocols([entry], {})).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'argument must be a string' }))
    }
    expect(() => convertALPNProtocols([new SharedArrayBuffer(256)], {})).toThrow(expect.objectContaining({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' }))
    expect(() => convertALPNProtocols([5], {})).toThrow(/The "string" argument must be of type string or an instance of Buffer or ArrayBuffer/)
  })

  it('copies a buffer it is given, leaves `out` alone for anything else, and throws where Node throws for a missing `out`', async () => {
    const { convertALPNProtocols } = await tlsModule()
    const given = Buffer.from([2, 104, 50])
    const out: { ALPNProtocols?: unknown } = {}
    convertALPNProtocols(given, out)
    expect(out.ALPNProtocols).not.toBe(given)
    given[0] = 9
    expect(Array.from(out.ALPNProtocols as Uint8Array)).toEqual([2, 104, 50])
    const kept = { ALPNProtocols: 1 }
    convertALPNProtocols(5, kept)
    expect(kept.ALPNProtocols).toBe(1)
    expect(convertALPNProtocols('h2', undefined as never)).toBeUndefined()
    expect(() => convertALPNProtocols(['h2'], undefined as never)).toThrow(TypeError)
  })
})

describe('getCiphers', () => {
  it.skipIf(!sameNode)('is Node\'s list', async () => {
    const { getCiphers } = await tlsModule()
    expect(getCiphers()).toEqual(nodeTls.getCiphers())
  })

  it('is a new array each call, sorted, in lower case and without a duplicate', async () => {
    const { getCiphers } = await tlsModule()
    const first = getCiphers()
    expect(getCiphers()).not.toBe(first)
    first.pop()
    expect(getCiphers()).toHaveLength(first.length + 1)
    expect(first).toEqual([...first].sort())
    expect(first.every((name) => name === name.toLowerCase())).toBe(true)
    expect(new Set(first).size).toBe(first.length)
  })
})

describe('the defaults tls exports as data', () => {
  const NAMES = ['CLIENT_RENEG_LIMIT', 'CLIENT_RENEG_WINDOW', 'DEFAULT_CIPHERS', 'DEFAULT_ECDH_CURVE', 'DEFAULT_MIN_VERSION', 'DEFAULT_MAX_VERSION'] as const

  it.skipIf(!sameNode).each(NAMES)('%s is Node\'s value, in the module and as a named export', async (name) => {
    const tls = await tlsModule()
    expect((tls.default as unknown as Record<string, unknown>)[name]).toBe(nodeTls[name])
    expect(tls[name]).toBe(nodeTls[name])
  })

  it.each(NAMES)('%s is writable, enumerable and configurable data on the module, as in Node', async (name) => {
    const tls = await tlsModule()
    expect(Object.getOwnPropertyDescriptor(tls.default, name)).toMatchObject({ writable: true, enumerable: true, configurable: true })
  })

  it('an assignment changes what createSecureContext holds, and nothing a connection negotiates', async () => {
    const tls = await tlsModule()
    const module = tls.default as unknown as Record<string, string>
    try {
      module.DEFAULT_MIN_VERSION = 'TLSv1.3'
      module.DEFAULT_MAX_VERSION = 'TLSv1.2'
      const { context } = tls.createSecureContext({})
      expect([context.getMinProto(), context.getMaxProto()]).toEqual([0x0304, 0x0303])
      module.DEFAULT_MIN_VERSION = 'TLSv1.9'
      expect(() => tls.createSecureContext({})).toThrow(/"TLSv1.9" is not a valid minimum TLS protocol version/)
      expect(tls.DEFAULT_MIN_VERSION).toBe('TLSv1.2')
    } finally {
      module.DEFAULT_MIN_VERSION = 'TLSv1.2'
      module.DEFAULT_MAX_VERSION = 'TLSv1.3'
    }
  })
})

interface Installed { secureCalls: Array<Record<string, unknown>> }

/** A stand-in for the broker that records what `connectSecure` is asked for and answers a verified handshake. */
function installFakeOrivon (): Installed {
  const state: Installed = { secureCalls: [] }
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      connectSecure: async (opts: Record<string, unknown>) => { state.secureCalls.push(opts); return Object.assign(createFakeTcpSocket({ remotePort: 443 }).socket, { authorized: true }) }
    }
  } as unknown as Orivon
  return state
}

function secureConnect (socket: NodeJS.EventEmitter): Promise<'secureConnect' | Error> {
  return new Promise((resolve) => {
    socket.once('secureConnect', () => resolve('secureConnect'))
    socket.once('error', (error: Error) => resolve(error))
  })
}

describe('tls.connect takes the trust, the certificate and the key from a secureContext', () => {
  it('sends the context\'s ca, cert, key and passphrase, and ignores those of the options, as Node does', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const secureContext = tls.createSecureContext({ ca: [Buffer.from('CA-ONE'), 'CA-TWO'], cert: Buffer.from(certs.CLIENT_CERT), key: [{ pem: certs.CLIENT_KEY, passphrase: 'pw' }] })
    const socket = tls.connect({
      host: 'example.test', port: 443, secureContext,
      ca: 'IGNORED-CA', cert: 'IGNORED-CERT', key: 'IGNORED-KEY', pfx: Buffer.from('IGNORED-PFX'), passphrase: 'ignored',
      servername: 'example.test', ALPNProtocols: ['h2'], rejectUnauthorized: false, minVersion: 'TLSv1.3'
    })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls).toEqual([{
      host: 'example.test', port: 443, signal: expect.any(AbortSignal),
      ca: ['CA-ONE', 'CA-TWO'], cert: certs.CLIENT_CERT, key: certs.CLIENT_KEY, passphrase: 'pw',
      servername: 'example.test', alpnProtocols: ['h2'], rejectUnauthorized: false
    }])
    socket.destroy()
  })

  it('sends a PKCS#12 bundle and its passphrase', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const socket = tls.connect({ host: 'example.test', port: 443, secureContext: tls.createSecureContext({ pfx: Buffer.from(certs.CLIENT_PFX_BASE64, 'base64'), passphrase: 'secret' }) })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]).toMatchObject({ pfx: new Uint8Array(Buffer.from(certs.CLIENT_PFX_BASE64, 'base64')), passphrase: 'secret' })
    expect(state.secureCalls[0]).not.toHaveProperty('ca')
    socket.destroy()
  })

  it('a context with no ca trusts the built-in roots: no ca is sent, and the options\' own ca is ignored', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const socket = tls.connect({ host: 'example.test', port: 443, secureContext: tls.createSecureContext(), ca: 'IGNORED-CA' })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]).not.toHaveProperty('ca')
    socket.destroy()
  })

  it('a context built with an empty ca array trusts nothing: an empty ca is sent', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const socket = tls.connect({ host: 'example.test', port: 443, secureContext: tls.createSecureContext({ ca: [] }) })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]).toMatchObject({ ca: [] })
    socket.destroy()
  })

  describe('fixes the list setDefaultCACertificates holds when the context is made, as Node does', () => {
    const [ROOT_ONE, ROOT_TWO] = nodeTls.rootCertificates as unknown as [string, string]
    const pemOne = pemOf(certificatesIn(ROOT_ONE)[0] as Uint8Array)

    /** The options connectSecure was asked for by one connection that takes `secureContext`. */
    async function dial (tls: TlsModule, state: Installed, secureContext?: unknown): Promise<Record<string, unknown>> {
      const socket = tls.connect({ host: 'example.test', port: 443, secureContext })
      expect(await secureConnect(socket)).toBe('secureConnect')
      socket.destroy()
      return state.secureCalls[state.secureCalls.length - 1] ?? {}
    }

    it('a context made before the list is set does not trust it, and a call that names none does', async () => {
      const state = installFakeOrivon()
      const tls = await tlsModule()
      const before = tls.createSecureContext()
      tls.setDefaultCACertificates([ROOT_ONE])
      const after = tls.createSecureContext()
      expect(await dial(tls, state, before)).not.toHaveProperty('ca')
      expect((await dial(tls, state, after)).ca).toBe(pemOne)
      expect((await dial(tls, state)).ca).toBe(pemOne)
    })

    it('a context made after the list is set keeps trusting it when the list is replaced or emptied; a call that names none follows the list', async () => {
      const state = installFakeOrivon()
      const tls = await tlsModule()
      tls.setDefaultCACertificates([ROOT_ONE])
      const made = tls.createSecureContext()
      tls.setDefaultCACertificates([ROOT_TWO])
      expect((await dial(tls, state, made)).ca).toBe(pemOne)
      expect((await dial(tls, state)).ca).toBe(pemOf(certificatesIn(ROOT_TWO)[0] as Uint8Array))
      tls.setDefaultCACertificates([])
      expect((await dial(tls, state, made)).ca).toBe(pemOne)
      expect((await dial(tls, state)).ca).toEqual([])
    })

    it('a context made while the list is empty trusts nothing, and stays so when a list is set', async () => {
      const state = installFakeOrivon()
      const tls = await tlsModule()
      tls.setDefaultCACertificates([])
      const made = tls.createSecureContext()
      tls.setDefaultCACertificates([ROOT_ONE])
      expect((await dial(tls, state, made)).ca).toEqual([])
    })

    it('a context takes the list at the moment `addRootCerts` runs, and one with a ca of its own never takes it', async () => {
      const state = installFakeOrivon()
      const tls = await tlsModule()
      tls.setDefaultCACertificates([ROOT_ONE])
      const bare = new tls.SecureContext()
      const own = tls.createSecureContext({ ca: 'OWN-CA' })
      tls.setDefaultCACertificates([ROOT_TWO])
      bare.context.addRootCerts()
      expect((await dial(tls, state, bare)).ca).toBe(pemOf(certificatesIn(ROOT_TWO)[0] as Uint8Array))
      expect((await dial(tls, state, own)).ca).toEqual(['OWN-CA'])
    })
  })

  it('takes what an app adds to `context` after building it', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const secureContext = new tls.SecureContext()
    secureContext.context.addCACert('LATE-CA')
    secureContext.context.setCert('LATE-CERT')
    secureContext.context.setKey('LATE-KEY', 'pw')
    const socket = tls.connect({ host: 'example.test', port: 443, secureContext })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]).toMatchObject({ ca: ['LATE-CA'], cert: 'LATE-CERT', key: 'LATE-KEY', passphrase: 'pw' })
    socket.destroy()
  })

  it('reads the context when the socket is built: a later change does not reach it', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const secureContext = tls.createSecureContext({ ca: 'FIRST-CA' })
    const socket = tls.connect({ host: 'example.test', port: 443, secureContext })
    secureContext.context.addCACert('SECOND-CA')
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]).toMatchObject({ ca: ['FIRST-CA'] })
    socket.destroy()
  })

  it.each([
    ['minVersion', 'TLSv1.3'], ['ciphers', 'TLS_AES_256_GCM_SHA384'], ['ecdhCurve', 'prime256v1'], ['sigalgs', 'ECDSA+SHA256'],
    ['crl', CRL], ['dhparam', 'auto'], ['secureOptions', 1], ['sessionTimeout', 10], ['allowPartialTrustChain', true]
  ])('takes a context with %s, which the browser would not apply, to the shim\'s own TLS', async (name, value) => {
    installFakeOrivon()
    const tls = await tlsModule()
    const { connectNeedsEngine } = await import('../../tls-engine/route.js')
    expect(connectNeedsEngine({ secureContext: tls.createSecureContext({ [name]: value }) })).toBe(true)
    expect(connectNeedsEngine({ secureContext: tls.createSecureContext({ ca: 'CA' }) })).toBe(false)
  })

  it('throws Node\'s ERR_TLS_INVALID_CONTEXT, at once, for a secureContext that is none, and takes a falsy one as absent', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    for (const secureContext of [{}, { context: {} }, 'x', 1, true]) {
      expect(() => tls.connect({ host: 'example.test', port: 443, secureContext })).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_TLS_INVALID_CONTEXT', message: 'context must be a SecureContext' }))
      if (sameNode) expect(() => nodeTls.connect({ host: '127.0.0.1', port: 1, secureContext } as never)).toThrow(expect.objectContaining({ code: 'ERR_TLS_INVALID_CONTEXT', message: 'context must be a SecureContext' }))
    }
    expect(() => new tls.TLSSocket(undefined, { secureContext: {} })).toThrow(/context must be a SecureContext/)
    expect(state.secureCalls).toHaveLength(0)
    for (const secureContext of [0, '', null, undefined, false]) {
      const socket = tls.connect({ host: 'example.test', port: 443, secureContext, ca: 'OPTIONS-CA' })
      expect(await secureConnect(socket)).toBe('secureConnect')
      socket.destroy()
    }
    expect(state.secureCalls.map((call) => call.ca)).toEqual(Array(5).fill('OPTIONS-CA'))
  })

  it('joins the built-in roots and a context\'s own ca into the one string the browser takes', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const secureContext = tls.createSecureContext({ ca: 'OWN-CA' })
    secureContext.context.addRootCerts()
    const socket = tls.connect({ host: 'example.test', port: 443, secureContext })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]?.ca).toBe([...tls.rootCertificates, 'OWN-CA'].join('\n'))
    socket.destroy()
  })

  it('joins a ca list longer than the browser takes, as [...rootCertificates, mine] is', async () => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const socket = tls.connect({ host: 'example.test', port: 443, ca: [...tls.rootCertificates, 'MINE'] })
    expect(await secureConnect(socket)).toBe('secureConnect')
    expect(state.secureCalls[0]?.ca).toBe([...tls.rootCertificates, 'MINE'].join('\n'))
    socket.destroy()
  })

  it.each([
    ['two certificates', { cert: [certs.SERVER_CERT, certs.EC_CERT] }],
    ['two keys', { key: [certs.SERVER_KEY, certs.EC_KEY] }]
  ])('takes a context holding %s to the shim\'s own TLS, never to the browser\'s', async (_label, options) => {
    const state = installFakeOrivon()
    const tls = await tlsModule()
    const { connectNeedsEngine } = await import('../../tls-engine/route.js')
    expect(connectNeedsEngine({ secureContext: tls.createSecureContext(options) })).toBe(true)
    expect(state.secureCalls).toHaveLength(0)
  })
})
