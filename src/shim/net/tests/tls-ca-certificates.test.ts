// tls.rootCertificates and tls.getCACertificates, run beside Node's own: the same arguments go to both, and what each
// answers or throws must be the same. Node's list is the one the shim's file was written from (the check is skipped
// under another Node release). tls.setDefaultCACertificates and the PEM reader behind it are held in tls-default-ca.test.ts;
// here a call only sets a list to see what getCACertificates answers, and Node's setDefaultCACertificates is process-wide,
// so every case ends by putting Node's default list back.

import nodeTls from 'node:tls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROOT_CERTIFICATES } from '../root-certificates.js'
import { ROOT_CERTIFICATES_NODE_VERSION } from '../root-certificates.generated.js'
import { certificatesIn, pemOf } from '../tls-pem.js'

type TlsShim = typeof import('../tls.js')
type Held = typeof import('../tls-context.js')

const SAME_NODE = process.versions.node === ROOT_CERTIFICATES_NODE_VERSION
const NODE_HAS_THE_API = typeof nodeTls.setDefaultCACertificates === 'function'
const [FIRST, SECOND] = nodeTls.rootCertificates as unknown as [string, string]

/** What Node answers before anything in this file has set a list: its own bundle, in its own array. */
const NODE_UNTOUCHED_DEFAULT = NODE_HAS_THE_API ? nodeTls.getCACertificates('default') : []
/** Whether Node's default list is the one it ships: NODE_EXTRA_CA_CERTS and `--use-openssl-ca` make it the computer's. */
const NODE_HAS_ITS_OWN_STORE = process.env.NODE_EXTRA_CA_CERTS === undefined && !/--use-(openssl|system)-ca/.test(`${process.env.NODE_OPTIONS ?? ''} ${process.execArgv.join(' ')}`)

let shim: TlsShim

beforeEach(async () => {
  vi.resetModules()
  shim = await import('../tls.js')
})

afterEach(() => {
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

describe('the bundled list', () => {
  it.skipIf(!SAME_NODE)('is the list of the Node it was written from, entry for entry', () => {
    expect([...ROOT_CERTIFICATES]).toEqual([...nodeTls.rootCertificates])
    expect(ROOT_CERTIFICATES).toHaveLength(146)
  })

  it('is one frozen array that tls.rootCertificates, the default export and getCACertificates("bundled") all hand out', () => {
    expect(Object.isFrozen(ROOT_CERTIFICATES)).toBe(true)
    expect(Object.isFrozen(shim.rootCertificates)).toBe(true)
    expect(shim.rootCertificates).toEqual(ROOT_CERTIFICATES)
    expect(shim.default.rootCertificates).toBe(shim.rootCertificates)
    expect(shim.getCACertificates('bundled')).toBe(shim.rootCertificates)
    expect((shim.default as unknown as { getCACertificates: (type: string) => unknown }).getCACertificates('bundled')).toBe(shim.rootCertificates)
  })

  it('is built once, the first time it is asked for, whichever way', async () => {
    const lazy = await import('../root-certificates.js')
    expect(lazy.bundledRootCertificates()).toBe(lazy.bundledRootCertificates())
    expect(lazy.bundledRootCertificates()).toBe(lazy.ROOT_CERTIFICATES)
  })

  it('cannot be assigned over, redefined or deleted, as Node cannot: the default export holds a getter', () => {
    const real = Object.getOwnPropertyDescriptor(nodeTls, 'rootCertificates')
    const mine = Object.getOwnPropertyDescriptor(shim.default, 'rootCertificates')
    expect(typeof real?.get).toBe('function')
    expect(real?.set).toBeUndefined()
    expect(typeof mine?.get).toBe('function')
    expect({ set: mine?.set, enumerable: mine?.enumerable, configurable: mine?.configurable }).toEqual({ set: real?.set, enumerable: real?.enumerable, configurable: real?.configurable })
    expect(() => { (shim.default as unknown as { rootCertificates: unknown }).rootCertificates = [] }).toThrow(TypeError)
    expect(() => { (nodeTls as { rootCertificates: unknown }).rootCertificates = [] }).toThrow(TypeError)
    const shimTls: object = shim.default
    const realTls: object = nodeTls
    expect(() => Object.defineProperty(shimTls, 'rootCertificates', { value: [] })).toThrow(TypeError)
    expect(() => Object.defineProperty(realTls, 'rootCertificates', { value: [] })).toThrow(TypeError)
    expect(Reflect.deleteProperty(shimTls, 'rootCertificates')).toBe(false)
    expect(Reflect.deleteProperty(realTls, 'rootCertificates')).toBe(false)
    expect(Object.keys(shim.default)).toContain('rootCertificates')
  })

  it('is what every entry of it reads as: a certificate this reader accepts, each once', () => {
    const unique = new Set<string>()
    for (const pem of ROOT_CERTIFICATES) {
      const read = certificatesIn(pem)
      expect(read, pem.slice(0, 80)).toHaveLength(1)
      unique.add(pemOf(read[0] as Uint8Array))
    }
    expect(unique.size).toBe(ROOT_CERTIFICATES.length)
  })
})

describe.skipIf(!NODE_HAS_THE_API)('getCACertificates, beside Node', () => {
  const types: unknown[] = [undefined, 'default', 'bundled', 'system', 'extra', 1, null, true, {}, [], 'nope', '', 'DEFAULT', 'it\'s', 'say "it\'s"', 'a\nb\tc\\d', 'x'.repeat(300), 'tab\u0007bell']

  it.each(types.map((type) => [JSON.stringify(type)?.slice(0, 40) ?? 'undefined', type] as const))('answers %s as Node does, an error included', (_label, type) => {
    const mine = outcome(() => shim.getCACertificates(type as string))
    const real = outcome(() => nodeTls.getCACertificates(type as 'default'))
    const shape = (value: unknown): unknown => {
      const seen = value as { returned?: readonly string[] }
      // `system` and `extra` are the machine's store and NODE_EXTRA_CA_CERTS in Node, and nothing a page can read.
      return seen.returned === undefined ? value : { frozen: Object.isFrozen(seen.returned), length: type === 'system' || type === 'extra' ? 0 : seen.returned.length }
    }
    expect(shape(mine)).toEqual(shape(real))
  })

  it('has the length and name of Node\'s functions', () => {
    expect(shim.getCACertificates.length).toBe(nodeTls.getCACertificates.length)
    expect(shim.getCACertificates.name).toBe(nodeTls.getCACertificates.name)
    expect(shim.setDefaultCACertificates.length).toBe(nodeTls.setDefaultCACertificates.length)
    expect(shim.setDefaultCACertificates.name).toBe(nodeTls.setDefaultCACertificates.name)
  })

  it('answers system and extra with an empty frozen array each, the same one every time, and default with the bundled list while none is set', () => {
    for (const type of ['system', 'extra'] as const) {
      expect(shim.getCACertificates(type)).toEqual([])
      expect(Object.isFrozen(shim.getCACertificates(type))).toBe(true)
      expect(shim.getCACertificates(type)).toBe(shim.getCACertificates(type))
    }
    if (process.env.NODE_EXTRA_CA_CERTS === undefined) expect(nodeTls.getCACertificates('extra')).toEqual([])
    if (NODE_HAS_ITS_OWN_STORE) expect(shim.getCACertificates('default')).toEqual(NODE_UNTOUCHED_DEFAULT)
    expect(shim.getCACertificates('default')).toBe(shim.getCACertificates())
    expect(shim.getCACertificates('default')).not.toBe(shim.getCACertificates('bundled'))
    expect(NODE_UNTOUCHED_DEFAULT).not.toBe(nodeTls.rootCertificates)
  })
})

describe('getCACertificates("default") follows setDefaultCACertificates', () => {
  /** The default list as a connection sends it: the PEMs joined, as `defaultCaOption` does. */
  const sent = (): string => shim.getCACertificates('default').join('')

  it('answers the list as it stands, in the order given, and the bundled list again only in its own call', () => {
    shim.setDefaultCACertificates([SECOND, FIRST])
    expect(shim.getCACertificates('default').map((pem) => pemOf(certificatesIn(pem)[0] as Uint8Array))).toEqual([SECOND, FIRST].map((pem) => pemOf(certificatesIn(pem)[0] as Uint8Array)))
    expect(shim.getCACertificates('bundled')).toBe(shim.rootCertificates)
    shim.setDefaultCACertificates([])
    expect(shim.getCACertificates('default')).toEqual([])
    expect(shim.getCACertificates('bundled')).toBe(shim.rootCertificates)
  })

  it('is what a secureContext made now holds, while one made earlier holds the list that stood then', async () => {
    const { heldCredentials }: Held = await import('../tls-context.js')
    const before = shim.createSecureContext()
    shim.setDefaultCACertificates([FIRST])
    const first = shim.createSecureContext()
    const firstSent = sent()
    shim.setDefaultCACertificates([SECOND])
    const second = shim.createSecureContext()

    expect(heldCredentials(before)?.ca).toBeUndefined()
    expect(heldCredentials(first)?.ca).toBe(firstSent)
    expect(heldCredentials(second)?.ca).toBe(sent())
    expect(sent()).not.toBe(firstSent)
    shim.setDefaultCACertificates([])
    expect(heldCredentials(second)?.ca).toBe(pemOf(certificatesIn(SECOND)[0] as Uint8Array))
    expect(heldCredentials(shim.createSecureContext())?.ca).toEqual([])
  })
})
