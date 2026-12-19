// tls.setDefaultCACertificates and the PEM reader behind it, run beside Node's own: the same arguments go to both, and
// what each answers, throws, and holds afterwards must be the same. The certificates are the ones `node:tls` ships as
// `rootCertificates`, and Node's setDefaultCACertificates is process-wide, so every case ends by putting Node's default
// list back. The last block reads what tls.connect sends of the list, over a stubbed orivon.net.connectSecure.

import nodeTls from 'node:tls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Buffer as PageBuffer } from 'buffer'
import { certificatesIn, pemOf } from '../tls-pem.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { Orivon } from '../../../contracts/capability-api.js'

type TlsShim = typeof import('../tls.js')
type DefaultCa = typeof import('../tls-default-ca.js')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const NODE_HAS_THE_API = typeof nodeTls.setDefaultCACertificates === 'function'
const ROOT_CERTIFICATES: readonly string[] = nodeTls.rootCertificates
const [FIRST, SECOND, THIRD] = ROOT_CERTIFICATES as unknown as [string, string, string]

/** One certificate's PEM body, whole, and its DER. */
const BODY = FIRST.split('\n').slice(1, -1).join('')
const DER = PageBuffer.from(BODY, 'base64')
const armoured = (base64: string, name = 'CERTIFICATE', end = name): string => `-----BEGIN ${name}-----\n${base64}\n-----END ${end}-----\n`

let shim: TlsShim
let defaultCa: DefaultCa

beforeEach(async () => {
  vi.resetModules()
  shim = await import('../tls.js')
  defaultCa = await import('../tls-default-ca.js')
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  if (NODE_HAS_THE_API) nodeTls.setDefaultCACertificates(nodeTls.rootCertificates)
})

/** What a call did, as something two calls can be compared by: its answer, or the error's name, code, message and own fields. */
function outcome (call: () => unknown): unknown {
  try {
    return { returned: call() }
  } catch (thrown) {
    const error = thrown as Error & Record<string, unknown>
    return { threw: { name: error.name, constructor: error.constructor.name, message: error.message, own: Object.fromEntries(Object.entries(error)) } }
  }
}

/** The list the shim holds, empty while none is set. */
const held = (): readonly string[] => defaultCa.configuredCACertificates() ?? []

/** The default list a module holds, sorted: Node answers in the order of its own store, the shim in the order it was given. */
const defaults = (tls: typeof nodeTls | TlsShim): string[] => [...(tls === shim ? held() : nodeTls.getCACertificates())].sort()

describe('the PEM reader', () => {
  it('reads every certificate Node ships as a root, each once, and writes each as one block', () => {
    expect(ROOT_CERTIFICATES.length).toBeGreaterThan(100)
    const unique = new Set<string>()
    for (const pem of ROOT_CERTIFICATES) {
      const read = certificatesIn(pem)
      expect(read, pem.slice(0, 80)).toHaveLength(1)
      unique.add(pemOf(read[0] as Uint8Array))
    }
    expect(unique.size).toBe(ROOT_CERTIFICATES.length)
  })
})

it.skipIf(!NODE_HAS_THE_API)('setDefaultCACertificates has the length and name of Node\'s', () => {
  expect(shim.setDefaultCACertificates.length).toBe(nodeTls.setDefaultCACertificates.length)
  expect(shim.setDefaultCACertificates.name).toBe(nodeTls.setDefaultCACertificates.name)
})

/** The inputs both implementations are given, each a way of passing a list. */
const bad = armoured('AAAA')
const mutated = (change: (der: Buffer) => void): string => {
  const copy = Buffer.from(DER)
  change(copy)
  return armoured(copy.toString('base64'))
}
/** The PEM of the first bundled root that has a name written as a UTF8String, with the first byte of that string changed to one UTF-8 never starts with. */
function withBadUtf8Name (): string {
  for (const pem of ROOT_CERTIFICATES) {
    const der = Buffer.from(pem.split('\n').slice(1, -1).join(''), 'base64')
    // An attribute of a name: OBJECT IDENTIFIER 2.5.4.x (06 03 55 04 xx), then the UTF8String (0c, a short length).
    for (let at = 0; at < der.length - 8; at++) {
      if (der[at] === 0x06 && der[at + 1] === 3 && der[at + 2] === 0x55 && der[at + 3] === 0x04 && der[at + 5] === 0x0c && (der[at + 6] ?? 0x80) < 0x80) {
        der[at + 7] = 0x80
        return armoured(der.toString('base64'))
      }
    }
  }
  throw new Error('no bundled root has a UTF8String name')
}
const inputs: Array<readonly [string, () => unknown]> = [
  ['no argument', () => undefined],
  ['null', () => null],
  ['a string', () => 'x'],
  ['an object', () => ({})],
  ['a typed array', () => new Uint8Array(3)],
  ['a number among strings', () => [FIRST, 3]],
  ['a number', () => [1]],
  ['null in the list', () => [null]],
  ['an object in the list', () => [{}]],
  ['a hole in the list', () => [SECOND, , THIRD]],
  ['an empty list', () => []],
  ['an empty string', () => ['']],
  ['text with no block', () => ['junk']],
  ['only white space', () => ['  \n']],
  ['two certificates and a block that is not one', () => [FIRST, 'junk']],
  ['one string', () => [FIRST]],
  ['a Buffer', () => [Buffer.from(SECOND)]],
  ['a Uint8Array', () => [new TextEncoder().encode(THIRD)]],
  ['a DataView', () => [new DataView(new TextEncoder().encode(THIRD).buffer)]],
  ['two certificates in one string', () => [`${FIRST}\n${SECOND}`]],
  ['one certificate twice', () => [FIRST, FIRST]],
  ['one certificate in three forms', () => [FIRST, FIRST.replace(/\n/g, '\r\n'), Buffer.from(FIRST)]],
  ['CRLF line ends', () => [FIRST.replace(/\n/g, '\r\n')]],
  ['text before and after the block', () => [`hello\n${FIRST}\ngoodbye`]],
  ['text before the dashes on their line', () => [`x${FIRST}`]],
  ['an indented block', () => [`  ${FIRST}`]],
  ['white space after the dashes', () => [FIRST.replace('CERTIFICATE-----\n', 'CERTIFICATE----- \n')]],
  ['a NUL after the last line', () => [`${FIRST}\0`]],
  ['an X509 CERTIFICATE block', () => [armoured(BODY, 'X509 CERTIFICATE')]],
  ['a TRUSTED CERTIFICATE block', () => [armoured(BODY, 'TRUSTED CERTIFICATE')]],
  ['a lower case begin line', () => [armoured(BODY).replace('BEGIN', 'begin')]],
  ['a PRIVATE KEY block beside a certificate', () => [`${FIRST}\n${armoured('AAAA', 'PRIVATE KEY')}`]],
  ['an empty PRIVATE KEY block', () => [`${FIRST}\n-----BEGIN PRIVATE KEY-----\n-----END PRIVATE KEY-----\n`]],
  ['an empty CERTIFICATE block', () => ['-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----\n']],
  ['an empty CERTIFICATE block beside a certificate', () => [`${FIRST}\n-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----\n`]],
  ['a PRIVATE KEY block with no end', () => [`${FIRST}\n-----BEGIN PRIVATE KEY-----\nAAAA\n`]],
  ['a PRIVATE KEY block that ends as another', () => [`${FIRST}\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PUBLIC KEY-----\n`]],
  ['a PRIVATE KEY block of bad base64', () => [`${FIRST}\n-----BEGIN PRIVATE KEY-----\n!!!!\n-----END PRIVATE KEY-----\n`]],
  ['a PRIVATE KEY block with a header', () => [`${FIRST}\n-----BEGIN PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\nAAAA\n-----END PRIVATE KEY-----\n`]],
  ['a certificate block with a header', () => [`-----BEGIN CERTIFICATE-----\nProc-Type: 4,ENCRYPTED\n\n${BODY}\n-----END CERTIFICATE-----\n`]],
  ['a blank line inside the body', () => [`-----BEGIN CERTIFICATE-----\n${BODY.slice(0, 200)}\n\n${BODY.slice(200)}\n-----END CERTIFICATE-----\n`]],
  ['a block that ends as another', () => [armoured(BODY, 'CERTIFICATE', 'TRUSTED CERTIFICATE')]],
  ['a block that never ends', () => [`${FIRST}\n-----BEGIN CERTIFICATE-----\nAAAA\n`]],
  ['a begin line alone', () => ['-----BEGIN CERTIFICATE-----']],
  ['an end line alone', () => ['-----END CERTIFICATE-----']],
  ['the dashes with no name', () => ['-----BEGIN -----\nAAAA\n-----END -----\n']],
  ['the body on the begin line', () => [`-----BEGIN CERTIFICATE-----${BODY}-----END CERTIFICATE-----`]],
  ['an end line before the begin line', () => [`-----END CERTIFICATE-----\n${FIRST}`]],
  ['an end line in lower case', () => [FIRST.replace('END', 'end')]],
  ['a body of one line', () => [armoured(BODY)]],
  ['a body of 64 columns', () => [armoured(BODY.match(/.{1,64}/g)?.join('\n') ?? '')]],
  ['a body of 76 columns', () => [armoured(BODY.match(/.{1,76}/g)?.join('\n') ?? '')]],
  ['a body with spaces after each line', () => [armoured(BODY.match(/.{1,64}/g)?.join(' \n') ?? '')]],
  ['a character outside base64', () => [armoured(`${BODY.slice(0, 100)}!!${BODY.slice(102)}`)]],
  ['base64 with no padding', () => [armoured(BODY.slice(0, -1))]],
  ['an equals sign in the middle', () => [armoured('AAAA=AAA')]],
  ['base64 that is not a certificate', () => [bad]],
  ['a certificate and base64 that is not one', () => [`${FIRST}\n${bad}`]],
  ['base64 that is not one and a certificate', () => [`${bad}${FIRST}`]],
  ['a DER cut short', () => [armoured(DER.subarray(0, 100).toString('base64'))]],
  ['a DER with bytes after it', () => [armoured(Buffer.concat([DER, Buffer.from([1, 2, 3])]).toString('base64'))]],
  ['an empty SEQUENCE', () => [armoured(Buffer.from([0x30, 0]).toString('base64'))]],
  ['a SEQUENCE of three empty elements', () => [armoured(Buffer.from([0x30, 0x06, 0x30, 0, 0x30, 0, 0x03, 0x01, 0]).toString('base64'))]],
  ['an indefinite length', () => [armoured(Buffer.from([0x30, 0x80, 0x30, 0, 0x30, 0, 0x03, 0x01, 0, 0, 0]).toString('base64'))]],
  ['a changed tag', () => [mutated((der) => { der[0] = 0x31 })]],
  ['a changed length', () => [mutated((der) => { der[20] = 0xf2 })]],
  ['a changed byte of the signature', () => [mutated((der) => { der[der.length - 5] = (der[der.length - 5] ?? 0) ^ 0xff })]],
  ['a changed version', () => [mutated((der) => { der[8] = 0xa1 })]],
  ['an element with tag 0', () => [mutated((der) => { der[der.indexOf(Buffer.from([0x05, 0x00]))] = 0 })]],
  ['an object identifier that starts an arc with a padding byte', () => [mutated((der) => { der[der.indexOf(Buffer.from([0x2a, 0x86, 0x48])) + 1] = 0x80 })]],
  ['a name that is not UTF-8', () => [withBadUtf8Name()]],
  ['several blocks around a certificate', () => [`${armoured('BggqhkjOPQMBBw==', 'EC PARAMETERS')}${FIRST}\n${armoured('AAAA', 'PUBLIC KEY')}${SECOND}`]]
]

describe.skipIf(!NODE_HAS_THE_API)('setDefaultCACertificates, beside Node', () => {
  it.each(inputs.map(([label, make]) => [label, make] as const))('%s: the same answer, error and list', (_label, make) => {
    // Both start from one list of their own, so what a throwing call leaves behind is the list it found.
    for (const tls of [shim, nodeTls]) tls.setDefaultCACertificates([THIRD])
    const mine = outcome(() => shim.setDefaultCACertificates(make()))
    const real = outcome(() => nodeTls.setDefaultCACertificates(make() as string[]))
    expect(mine).toEqual(real)
    expect(defaults(shim)).toEqual(defaults(nodeTls))
    // Whatever the call did, the list is frozen and every entry is a PEM Node would write.
    expect(Object.isFrozen(held())).toBe(true)
    for (const pem of held()) expect(certificatesIn(pem)).toHaveLength(1)
  })

  it('refuses no certificate Node reads, and agrees with it on all but a few damaged ones, over a seeded set of damaged certificates', () => {
    let seed = 20240607
    const random = (below: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % below }
    // Node's bundled roots alone, the same on every host: the system's store differs from one machine to the next.
    const pool = ROOT_CERTIFICATES.slice(0, 60)
    let refusedByNode = 0
    let refusedByBoth = 0
    for (let round = 0; round < 500; round++) {
      let der = Buffer.from((pool[random(pool.length)] as string).split('\n').slice(1, -1).join(''), 'base64')
      const at = random(Math.min(der.length, 400))
      switch (random(4)) {
        case 0: der[at] = (der[at] ?? 0) ^ (1 << random(8)); break
        case 1: der[at] = random(256); break
        case 2: der = Buffer.concat([der.subarray(0, at), der.subarray(at + 1 + random(3))]); break
        default: der = Buffer.concat([der.subarray(0, at), Buffer.from([random(256)]), der.subarray(at)])
      }
      const pem = armoured(der.toString('base64'))
      const real = outcome(() => nodeTls.setDefaultCACertificates([pem])) as { threw?: { own: { code?: string } } }
      const mine = outcome(() => shim.setDefaultCACertificates([pem])) as { threw?: { own: { code?: string } } }
      if (real.threw === undefined) expect(mine.threw, `byte ${at}`).toBeUndefined()
      else {
        refusedByNode++
        if (mine.threw !== undefined) { refusedByBoth++; expect(mine.threw.own.code).toBe(real.threw.own.code) }
      }
    }
    expect(refusedByNode).toBeGreaterThan(80)
    expect(refusedByBoth / refusedByNode).toBeGreaterThan(0.95)
  })

  it('keeps the list it had when a call throws, as Node does, and replaces it when one returns', () => {
    for (const tls of [shim, nodeTls]) tls.setDefaultCACertificates([FIRST, SECOND])
    for (const tls of [shim, nodeTls]) expect(() => { tls.setDefaultCACertificates([THIRD, bad]) }).toThrow()
    expect(held()).toHaveLength(2)
    expect(defaults(shim)).toEqual(defaults(nodeTls))
    for (const tls of [shim, nodeTls]) tls.setDefaultCACertificates([THIRD])
    expect(held()).toHaveLength(1)
    expect(defaults(shim)).toEqual(defaults(nodeTls))
    for (const tls of [shim, nodeTls]) tls.setDefaultCACertificates([])
    expect(held()).toEqual([])
    expect(nodeTls.getCACertificates('default')).toEqual([])
  })

  it('writes each certificate as OpenSSL does: 64 columns, a line break after the end line, the DER and nothing after it', () => {
    const withTrailingBytes = armoured(Buffer.concat([DER, Buffer.from([1, 2, 3])]).toString('base64'))
    shim.setDefaultCACertificates([withTrailingBytes])
    nodeTls.setDefaultCACertificates([withTrailingBytes])
    const [written] = held() as [string]
    expect(written.endsWith('-----END CERTIFICATE-----\n')).toBe(true)
    expect(written.split('\n').slice(1, -3).every((line) => line.length === 64)).toBe(true)
    expect(PageBuffer.from(written.split('\n').slice(1, -2).join(''), 'base64').equals(DER)).toBe(true)
    expect([...held()]).toEqual(nodeTls.getCACertificates('default'))
  })

  it('returns the one frozen array until the next call, and a copy of what it was given', () => {
    const given = [FIRST, SECOND]
    shim.setDefaultCACertificates(given)
    given.push(THIRD)
    expect(held()).toHaveLength(2)
    expect(held()).toBe(held())
    const before = held()
    shim.setDefaultCACertificates([FIRST, SECOND])
    expect(held()).not.toBe(before)
    expect((shim.setDefaultCACertificates as (...args: unknown[]) => unknown)([FIRST], 'ignored')).toBeUndefined()
  })

  it('reads the whole trust store of this machine, every certificate of it', () => {
    const system = nodeTls.getCACertificates('system')
    if (system.length === 0) return
    for (const pem of system) expect(certificatesIn(pem), pem.slice(0, 120)).toHaveLength(1)
    shim.setDefaultCACertificates([...system])
    nodeTls.setDefaultCACertificates([...system])
    expect(defaults(shim)).toEqual(defaults(nodeTls))
  })
})

describe('what tls.connect sends of the list', () => {
  /** The options connectSecure was called with, for one connection. */
  async function dialled (options: Record<string, unknown>): Promise<Record<string, unknown>> {
    const calls: Array<Record<string, unknown>> = []
    const fake = createFakeTcpSocket({ remotePort: 443 })
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: { connectSecure: async (opts: Record<string, unknown>) => { calls.push(opts); return Object.assign(fake.socket, { authorized: true, alpnProtocol: false as const }) } }
    } as unknown as Orivon
    const socket = shim.connect({ host: 'example.test', port: 443, ...options })
    await new Promise<void>((resolve) => { socket.once('secureConnect', () => resolve()); socket.once('error', () => resolve()) })
    socket.destroy()
    return calls[0] ?? {}
  }

  it('sends no ca while no list is set, so the browser verifies against its own store', async () => {
    expect(await dialled({})).not.toHaveProperty('ca')
    expect(await dialled({ ca: undefined })).not.toHaveProperty('ca')
    expect(await dialled({ ca: null })).not.toHaveProperty('ca')
  })

  it('sends the list as one string once it is set, for a call that names none', async () => {
    shim.setDefaultCACertificates([FIRST, SECOND, THIRD])
    const list = held()
    expect(list).toHaveLength(3)
    expect((await dialled({})).ca).toBe(list.join(''))
    expect((await dialled({ ca: undefined })).ca).toBe(list.join(''))
    expect(certificatesIn(list.join(''))).toHaveLength(3)
  })

  it('sends the call\'s own ca instead, whatever the list', async () => {
    shim.setDefaultCACertificates([FIRST])
    expect((await dialled({ ca: SECOND })).ca).toBe(SECOND)
    expect((await dialled({ ca: [SECOND, THIRD] })).ca).toEqual([SECOND, THIRD])
  })

  it('counts the ca of a secureContext as the call\'s own, and sends the list for a context that holds none', async () => {
    shim.setDefaultCACertificates([FIRST])
    const own = (await dialled({ secureContext: shim.createSecureContext({ ca: SECOND }) })).ca
    expect(([] as unknown[]).concat(own).map(String)).toEqual([SECOND])
    expect((await dialled({ secureContext: shim.createSecureContext({}) })).ca).toBe(held().join(''))
  })

  it('sends an empty ca for an empty list, which trusts nothing as Node\'s does, and none again after a list replaces it', async () => {
    shim.setDefaultCACertificates([])
    expect((await dialled({})).ca).toEqual([])
    shim.setDefaultCACertificates([SECOND])
    expect((await dialled({})).ca).toBe(held().join(''))
  })

  it('sends every root Node ships inside the browser\'s limit on a ca: one entry, under 512 KiB', async () => {
    shim.setDefaultCACertificates([...ROOT_CERTIFICATES])
    const { ca } = await dialled({})
    expect(typeof ca).toBe('string')
    expect((ca as string).length).toBeLessThan(512 * 1024)
    expect(certificatesIn(ca as string)).toHaveLength(ROOT_CERTIFICATES.length)
  })

  it('reaches https.request through the same dial', async () => {
    shim.setDefaultCACertificates([FIRST])
    const calls: Array<Record<string, unknown>> = []
    const fake = createFakeTcpSocket({ remotePort: 443 })
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: { connectSecure: async (opts: Record<string, unknown>) => { calls.push(opts); return Object.assign(fake.socket, { authorized: true, alpnProtocol: false as const }) } }
    } as unknown as Orivon
    const { request } = await import('../../http/https.js')
    const req = request({ host: 'example.test', path: '/' })
    req.on('error', () => {})
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    req.destroy()
    expect(calls[0]?.ca).toBe(held().join(''))
  })
})
