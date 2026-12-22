// `tls.createSecureContext` and `tls.SecureContext`, `tls.convertALPNProtocols`, `tls.getCiphers`, and the defaults `tls`
// exports as data (`DEFAULT_CIPHERS`, `DEFAULT_MIN_VERSION`, ...).
//
// A SecureContext here is a holder of options, built the way Node builds one (the same options, in the same order, with
// the same checks of their types) over a `context` object with the methods Node's native one has for configuring it.
// Nothing is configured on an engine: the browser runs the handshake. What a connection can apply is the trust
// (`ca`, or the built-in roots), the client certificate, the key and a PKCS#12 bundle: `heldCredentials` hands those
// to ./tls-options.ts when a socket is given the context as `secureContext`. Versions, ciphers, curves, signature
// algorithms, revocation lists and session options are checked as Node checks their types and then only kept: the
// browser negotiates those itself. Key material is not parsed here either: Node refuses a malformed certificate when
// the context is built, and here the browser refuses it when a connection uses it.

import { Buffer } from 'buffer'
import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { defaultCaOption } from './tls-default-ca.js'

/** Node 24.11.1's `tls.getCiphers()`, as OpenSSL 3 lists them in lower case, sorted: the browser picks the cipher of a connection. */
const CIPHERS: readonly string[] = [
  'aes128-gcm-sha256', 'aes128-sha', 'aes128-sha256', 'aes256-gcm-sha384', 'aes256-sha', 'aes256-sha256',
  'dhe-psk-aes128-cbc-sha', 'dhe-psk-aes128-cbc-sha256', 'dhe-psk-aes128-gcm-sha256', 'dhe-psk-aes256-cbc-sha',
  'dhe-psk-aes256-cbc-sha384', 'dhe-psk-aes256-gcm-sha384', 'dhe-psk-chacha20-poly1305', 'dhe-rsa-aes128-gcm-sha256',
  'dhe-rsa-aes128-sha', 'dhe-rsa-aes128-sha256', 'dhe-rsa-aes256-gcm-sha384', 'dhe-rsa-aes256-sha',
  'dhe-rsa-aes256-sha256', 'dhe-rsa-chacha20-poly1305', 'ecdhe-ecdsa-aes128-gcm-sha256', 'ecdhe-ecdsa-aes128-sha',
  'ecdhe-ecdsa-aes128-sha256', 'ecdhe-ecdsa-aes256-gcm-sha384', 'ecdhe-ecdsa-aes256-sha', 'ecdhe-ecdsa-aes256-sha384',
  'ecdhe-ecdsa-chacha20-poly1305', 'ecdhe-psk-aes128-cbc-sha', 'ecdhe-psk-aes128-cbc-sha256', 'ecdhe-psk-aes256-cbc-sha',
  'ecdhe-psk-aes256-cbc-sha384', 'ecdhe-psk-chacha20-poly1305', 'ecdhe-rsa-aes128-gcm-sha256', 'ecdhe-rsa-aes128-sha',
  'ecdhe-rsa-aes128-sha256', 'ecdhe-rsa-aes256-gcm-sha384', 'ecdhe-rsa-aes256-sha', 'ecdhe-rsa-aes256-sha384',
  'ecdhe-rsa-chacha20-poly1305', 'psk-aes128-cbc-sha', 'psk-aes128-cbc-sha256', 'psk-aes128-gcm-sha256',
  'psk-aes256-cbc-sha', 'psk-aes256-cbc-sha384', 'psk-aes256-gcm-sha384', 'psk-chacha20-poly1305',
  'rsa-psk-aes128-cbc-sha', 'rsa-psk-aes128-cbc-sha256', 'rsa-psk-aes128-gcm-sha256', 'rsa-psk-aes256-cbc-sha',
  'rsa-psk-aes256-cbc-sha384', 'rsa-psk-aes256-gcm-sha384', 'rsa-psk-chacha20-poly1305', 'srp-aes-128-cbc-sha',
  'srp-aes-256-cbc-sha', 'srp-rsa-aes-128-cbc-sha', 'srp-rsa-aes-256-cbc-sha', 'tls_aes_128_ccm_8_sha256',
  'tls_aes_128_ccm_sha256', 'tls_aes_128_gcm_sha256', 'tls_aes_256_gcm_sha384', 'tls_chacha20_poly1305_sha256'
]

/** `tls.getCiphers()`: a new array each call, as Node's. */
export function getCiphers (): string[] {
  return [...CIPHERS]
}

export const CLIENT_RENEG_LIMIT = 3
export const CLIENT_RENEG_WINDOW = 600
export const DEFAULT_CIPHERS = 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:' +
  'ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:' +
  'ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:' +
  'DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA'
export const DEFAULT_ECDH_CURVE = 'auto'
export const DEFAULT_MIN_VERSION = 'TLSv1.2'
export const DEFAULT_MAX_VERSION = 'TLSv1.3'

/**
 * The object `tls`'s default export wraps, holding the six values Node's module holds as writable data. An app that
 * assigns `tls.DEFAULT_MIN_VERSION` writes here, and `createSecureContext` reads the value from here when it builds
 * a context, as Node's reads it from `require('tls')`. The named exports above are the values Node starts with.
 */
export const tlsExports: Record<string, unknown> & {
  CLIENT_RENEG_LIMIT: number
  CLIENT_RENEG_WINDOW: number
  DEFAULT_CIPHERS: string
  DEFAULT_ECDH_CURVE: string
  DEFAULT_MIN_VERSION: string
  DEFAULT_MAX_VERSION: string
} = { CLIENT_RENEG_LIMIT, CLIENT_RENEG_WINDOW, DEFAULT_CIPHERS, DEFAULT_ECDH_CURVE, DEFAULT_MIN_VERSION, DEFAULT_MAX_VERSION }

// ---------------------------------------------------------------------------------------------------------------
// convertALPNProtocols

/** An ArrayBuffer or a SharedArrayBuffer, the two buffers `Buffer.byteLength` measures. */
function isAnyArrayBuffer (value: unknown): value is ArrayBuffer | SharedArrayBuffer {
  return value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)
}

/** Node's `convertProtocols`: protocol names as one buffer of length-prefixed names, the form OpenSSL takes. */
function convertProtocols (protocols: readonly unknown[]): Buffer {
  const lengths: number[] = new Array<number>(protocols.length)
  const size = protocols.reduce<number>((total, entry, index) => {
    if (typeof entry !== 'string' && !ArrayBuffer.isView(entry) && !isAnyArrayBuffer(entry)) {
      throw invalidArgType('string', 'of type string or an instance of Buffer or ArrayBuffer', entry)
    }
    const length = typeof entry === 'string' ? Buffer.byteLength(entry) : entry.byteLength
    if (length > 255) {
      throw codedError(RangeError, 'ERR_OUT_OF_RANGE',
        `The byte length of the protocol at index ${index} exceeds the maximum length. It must be <= 255. Received ${length}`)
    }
    lengths[index] = length
    return total + 1 + length
  }, 0)
  const out = Buffer.alloc(size)
  let offset = 0
  for (let index = 0; index < protocols.length; index++) {
    const entry = protocols[index]
    // A Buffer entry passes the length check above and is refused here, as Node's `buf.write` refuses it.
    if (typeof entry !== 'string') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'argument must be a string')
    out[offset++] = lengths[index] ?? 0
    out.write(entry, offset)
    offset += lengths[index] ?? 0
  }
  return out
}

/**
 * `tls.convertALPNProtocols(protocols, out)`: sets `out.ALPNProtocols` to the length-prefixed buffer of an array of
 * names, or to a copy of a buffer or other view, and leaves `out` alone for anything else.
 */
export function convertALPNProtocols (protocols: unknown, out: { ALPNProtocols?: unknown }): void {
  if (Array.isArray(protocols)) {
    out.ALPNProtocols = convertProtocols(protocols)
  } else if (protocols instanceof Uint8Array) {
    out.ALPNProtocols = Buffer.from(protocols)
  } else if (ArrayBuffer.isView(protocols)) {
    out.ALPNProtocols = Buffer.from(protocols.buffer.slice(protocols.byteOffset, protocols.byteOffset + protocols.byteLength))
  }
}

// ---------------------------------------------------------------------------------------------------------------
// SecureContext

/** A PEM value as the context keeps it: text, or a copy of the bytes it was given. */
export type HeldPem = string | Uint8Array

export interface ContextState {
  /** `addRootCerts` was called: the context trusts the runtime's default trust, not a `ca` of its own. */
  roots: boolean
  /**
   * What a connection sends for that trust: the list `tls.setDefaultCACertificates` had set when `addRootCerts` ran
   * (Node fixes a context's roots when the context is made, so a later call does not reach it), or undefined when
   * none had been set and the browser's own store decides.
   */
  rootsCa: string | readonly string[] | undefined
  ca: HeldPem[]
  cert: HeldPem[]
  key: Array<{ pem: HeldPem, passphrase: string | undefined }>
  pfx: Array<{ buf: Uint8Array, passphrase: string | undefined }>
  minProto: number
  maxProto: number
  /** The tuning a connection on the shim's own TLS engine applies (../tls-engine/context.ts). */
  tuning: ContextTuning
  /** Grows with each change, so an engine context built from this one is rebuilt. */
  revision: number
}

export interface ContextTuning {
  ciphers?: string
  cipherSuites?: string
  sigalgs?: string
  curve?: string
  dh?: true | HeldPem
  options?: number
  sessionIdContext?: string
  sessionTimeout?: number
  ticketKeys?: Uint8Array
  partialChain?: boolean
  crl: HeldPem[]
}

const TLS1_VERSION = 0x0301
const TLS1_1_VERSION = 0x0302
const TLS1_2_VERSION = 0x0303
const TLS1_3_VERSION = 0x0304
const VERSION_NUMBERS: ReadonlyMap<string, number> = new Map([
  ['TLSv1', TLS1_VERSION], ['TLSv1.1', TLS1_1_VERSION], ['TLSv1.2', TLS1_2_VERSION], ['TLSv1.3', TLS1_3_VERSION]
])
/** OpenSSL's `SSL_OP_CIPHER_SERVER_PREFERENCE`, which `honorCipherOrder` sets. */
const SSL_OP_CIPHER_SERVER_PREFERENCE = 0x400000
const MAX_INT32 = 2 ** 31 - 1

/** A value as Node's `%j` prints it in an error message. */
function json (value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** A value as `util.inspect` shows it in a `Received ...` tail, for the kinds a context option is checked against. */
function shown (value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : String(value)
}

function toVersion (which: 'minimum' | 'maximum', value: unknown, fallback: unknown): number {
  const version = value ?? fallback
  const number = typeof version === 'string' ? VERSION_NUMBERS.get(version) : undefined
  if (number === undefined) throw codedError(TypeError, 'ERR_TLS_INVALID_PROTOCOL_VERSION', `${json(version)} is not a valid ${which} TLS protocol version`)
  return number
}

function isPemValue (value: unknown): value is string | ArrayBufferView {
  return typeof value === 'string' || ArrayBuffer.isView(value)
}

/** Node's check of a PEM option's type: a string, or a Buffer, typed array or DataView. */
function checkPemOption (name: string, value: unknown): asserts value is string | ArrayBufferView {
  if (typeof value !== 'string' && !ArrayBuffer.isView(value)) throw invalidOption(name, 'of type string or an instance of Buffer, TypedArray, or DataView', value)
}

function checkString (name: string, value: unknown): asserts value is string {
  if (typeof value !== 'string') throw invalidOption(name, 'of type string', value)
}

function bytesOf (view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
}

function heldPem (value: string | ArrayBufferView): HeldPem {
  return typeof value === 'string' ? value : bytesOf(value)
}

/** What `secureProtocol` sets: Node's method names, each a range of versions (`0` as the maximum is the highest there is). */
function protocolMethod (name: string, minimum: number): { min: number, max: number } {
  const family = /^(SSLv2|SSLv3|SSLv23|TLS|TLSv1|TLSv1_1|TLSv1_2)(?:_server|_client)?_method$/.exec(name)?.[1]
  switch (family) {
    case 'SSLv2': throw codedError(TypeError, 'ERR_TLS_INVALID_PROTOCOL_METHOD', 'SSLv2 methods disabled')
    case 'SSLv3': throw codedError(TypeError, 'ERR_TLS_INVALID_PROTOCOL_METHOD', 'SSLv3 methods disabled')
    case 'SSLv23': return { min: minimum, max: TLS1_2_VERSION }
    case 'TLS': return { min: 0, max: 0 }
    case 'TLSv1': return { min: TLS1_VERSION, max: TLS1_VERSION }
    case 'TLSv1_1': return { min: TLS1_1_VERSION, max: TLS1_1_VERSION }
    case 'TLSv1_2': return { min: TLS1_2_VERSION, max: TLS1_2_VERSION }
    default: throw codedError(TypeError, 'ERR_TLS_INVALID_PROTOCOL_METHOD', `Unknown method: ${name}`)
  }
}

const states = new WeakMap<object, ContextState>()

function stateOf (context: object): ContextState {
  const state = states.get(context)
  if (state === undefined) throw new TypeError('Illegal invocation')
  return state
}

/**
 * Node's native context, the object a `SecureContext` keeps as `context`: the configuring methods an app may call
 * (`addCACert`, `setCert`, `setKey`, `loadPKCS12`, `addRootCerts`, `setMinProto`, ...). The ones that only tune the
 * handshake answer as Node's do and change nothing; `getCertificate`, `getIssuer`, the engine and ticket-callback
 * methods are not here.
 */
class NativeSecureContext {
  constructor () {
    states.set(this, { roots: false, rootsCa: undefined, ca: [], cert: [], key: [], pfx: [], minProto: TLS1_2_VERSION, maxProto: TLS1_3_VERSION, tuning: { crl: [] }, revision: 0 })
  }

  init (secureProtocol?: unknown, minVersion?: unknown, maxVersion?: unknown): void {
    const state = stateOf(this)
    const range = typeof secureProtocol === 'string'
      ? protocolMethod(secureProtocol, Number(minVersion))
      : { min: Number(minVersion), max: Number(maxVersion) }
    state.minProto = range.min
    state.maxProto = range.max
  }

  setKey (key: unknown, passphrase?: unknown): void {
    if (isPemValue(key)) changed(this).key.push({ pem: heldPem(key), passphrase: typeof passphrase === 'string' ? passphrase : undefined })
  }

  setCert (cert: unknown): void {
    if (isPemValue(cert)) changed(this).cert.push(heldPem(cert))
  }

  addCACert (cert: unknown): void {
    if (isPemValue(cert)) changed(this).ca.push(heldPem(cert))
  }

  addRootCerts (): void {
    const state = changed(this)
    state.roots = true
    state.rootsCa = defaultCaOption()
  }

  loadPKCS12 (bundle: unknown, passphrase?: unknown): void {
    const buf = typeof bundle === 'string' ? Buffer.from(bundle) : ArrayBuffer.isView(bundle) ? bytesOf(bundle) : undefined
    if (buf === undefined) throw codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Unable to load PFX certificate')
    const text = typeof passphrase === 'string' ? passphrase : ArrayBuffer.isView(passphrase) ? new TextDecoder().decode(passphrase) : undefined
    changed(this).pfx.push({ buf: new Uint8Array(buf), passphrase: text })
  }

  getMinProto (): number { return stateOf(this).minProto }
  getMaxProto (): number { const { maxProto } = stateOf(this); return maxProto === 0 ? TLS1_3_VERSION : maxProto }
  setMinProto (version: unknown): void { if (typeof version === 'number') changed(this).minProto = version }
  setMaxProto (version: unknown): void { if (typeof version === 'number') changed(this).maxProto = version }

  setCiphers (ciphers?: unknown): void { if (typeof ciphers === 'string') tune(this, (t) => { t.ciphers = ciphers }) }
  setCipherSuites (suites?: unknown): void { if (typeof suites === 'string') tune(this, (t) => { t.cipherSuites = suites }) }
  setSigalgs (sigalgs?: unknown): void { if (typeof sigalgs === 'string') tune(this, (t) => { t.sigalgs = sigalgs }) }
  setECDHCurve (curve?: unknown): void { if (typeof curve === 'string') tune(this, (t) => { t.curve = curve }) }
  setDHParam (dhparam?: unknown): undefined {
    if (dhparam === true || isPemValue(dhparam)) tune(this, (t) => { t.dh = dhparam === true ? true : heldPem(dhparam) })
    else stateOf(this)
    return undefined
  }

  setOptions (options?: unknown): void { if (typeof options === 'number') tune(this, (t) => { t.options = options }) }
  setSessionIdContext (id?: unknown): void { if (typeof id === 'string') tune(this, (t) => { t.sessionIdContext = id }) }
  setSessionTimeout (seconds?: unknown): void { if (typeof seconds === 'number') tune(this, (t) => { t.sessionTimeout = seconds }) }
  setTicketKeys (keys?: unknown): void { if (ArrayBuffer.isView(keys)) tune(this, (t) => { t.ticketKeys = bytesOf(keys) }) }
  setAllowPartialTrustChain (): void { tune(this, (t) => { t.partialChain = true }) }
  addCRL (crl?: unknown): void { if (isPemValue(crl)) tune(this, (t) => { t.crl.push(heldPem(crl)) }) }
  close (): void { stateOf(this) }
}
// Set apart from the declaration, which a bundler may rename to keep it from the exported `SecureContext` below.
Object.defineProperty(NativeSecureContext, 'name', { value: 'SecureContext', configurable: true })

type NativeContext = NativeSecureContext

/** The state, marked as changed. */
function changed (context: object): ContextState {
  const state = stateOf(context)
  state.revision++
  return state
}

function tune (context: object, change: (tuning: ContextTuning) => void): void {
  const state = stateOf(context)
  change(state.tuning)
  state.revision++
}

/** What `new tls.SecureContext()` and `tls.createSecureContext()` return. */
export interface SecureContextInstance {
  context: NativeContext
}

export interface SecureContextConstructor {
  new (secureProtocol?: unknown, secureOptions?: unknown, minVersion?: unknown, maxVersion?: unknown): SecureContextInstance
  (secureProtocol?: unknown, secureOptions?: unknown, minVersion?: unknown, maxVersion?: unknown): SecureContextInstance
  readonly prototype: SecureContextInstance
}

/** `tls.SecureContext`: callable with or without `new`, as Node's. */
function secureContext (this: unknown, secureProtocol?: unknown, secureOptions?: unknown, minVersion?: unknown, maxVersion?: unknown): SecureContextInstance {
  if (!(this instanceof SecureContext)) return Reflect.construct(SecureContext, [secureProtocol, secureOptions, minVersion, maxVersion]) as SecureContextInstance
  const self = this as SecureContextInstance
  if (secureProtocol) {
    if (minVersion !== undefined && minVersion !== null) {
      throw codedError(TypeError, 'ERR_TLS_PROTOCOL_VERSION_CONFLICT', `TLS protocol version ${json(minVersion)} conflicts with secureProtocol ${json(secureProtocol)}`)
    }
    if (maxVersion !== undefined && maxVersion !== null) {
      throw codedError(TypeError, 'ERR_TLS_PROTOCOL_VERSION_CONFLICT', `TLS protocol version ${json(maxVersion)} conflicts with secureProtocol ${json(secureProtocol)}`)
    }
  }
  self.context = new NativeSecureContext()
  self.context.init(secureProtocol, toVersion('minimum', minVersion, tlsExports.DEFAULT_MIN_VERSION), toVersion('maximum', maxVersion, tlsExports.DEFAULT_MAX_VERSION))
  if (secureOptions) {
    if (typeof secureOptions !== 'number') throw invalidArgType('secureOptions', 'of type number', secureOptions)
    if (!Number.isInteger(secureOptions)) throw outOfRangeError('secureOptions', 'an integer', secureOptions)
    if (secureOptions < Number.MIN_SAFE_INTEGER || secureOptions > Number.MAX_SAFE_INTEGER) {
      throw outOfRangeError('secureOptions', `>= ${Number.MIN_SAFE_INTEGER} && <= ${Number.MAX_SAFE_INTEGER}`, secureOptions)
    }
    self.context.setOptions(secureOptions)
  }
  return self
}

export const SecureContext: SecureContextConstructor = Object.defineProperty(secureContext, 'name', { value: 'SecureContext', configurable: true }) as unknown as SecureContextConstructor

/** Node's `processCiphers`: the cipher list and the TLS 1.3 suites a `ciphers` string names, refused when it names none. */
function processCiphers (ciphers: unknown): { cipherList: string, cipherSuites: string } {
  const names = String(ciphers || tlsExports.DEFAULT_CIPHERS).split(':')
  const suite = (name: string): boolean => name.startsWith('TLS_') || name.startsWith('!TLS_')
  const cipherList = names.filter((name) => name.length > 0 && !suite(name)).join(':')
  const cipherSuites = names.filter((name) => name.length > 0 && suite(name)).join(':')
  if (cipherSuites === '' && cipherList === '') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.ciphers' is invalid. Received [ ${names.map((name) => `'${name}'`).join(', ')} ]`)
  }
  return { cipherList, cipherSuites }
}

function addEach (values: unknown, name: string, add: (value: string | ArrayBufferView) => void): void {
  for (const value of Array.isArray(values) ? values as unknown[] : [values]) {
    checkPemOption(name, value)
    add(value)
  }
}

/** Node's `configSecureContext`: the options of `createSecureContext`, applied to a context in Node's order. */
function configure (context: NativeContext, options: unknown): void {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
  const o = options as Record<string, unknown>
  const { ca, cert, key, passphrase, pfx, crl, dhparam, sigalgs, ticketKeys, sessionIdContext, sessionTimeout, privateKeyIdentifier, privateKeyEngine, clientCertEngine } = o
  const ciphers = o.ciphers === undefined ? tlsExports.DEFAULT_CIPHERS : o.ciphers
  const ecdhCurve = o.ecdhCurve === undefined ? tlsExports.DEFAULT_ECDH_CURVE || 'auto' : o.ecdhCurve

  if (ciphers !== undefined && ciphers !== null) checkString('ciphers', ciphers)
  const { cipherList, cipherSuites } = processCiphers(ciphers)
  if (cipherSuites !== '') context.setCipherSuites(cipherSuites)
  context.setCiphers(cipherList)
  if (cipherList === '' && context.getMinProto() < TLS1_3_VERSION && context.getMaxProto() > TLS1_2_VERSION) context.setMinProto(TLS1_3_VERSION)

  // A `ca` replaces the built-in roots, and none keeps them.
  if (ca) addEach(ca, 'ca', (pem) => { context.addCACert(pem) })
  else context.addRootCerts()
  if (o.allowPartialTrustChain) context.setAllowPartialTrustChain()
  if (cert) addEach(cert, 'cert', (pem) => { context.setCert(pem) })

  if (key) {
    const setKey = (pem: unknown, pass: unknown): void => {
      checkPemOption('key', pem)
      if (pass !== undefined && pass !== null) checkString('passphrase', pass)
      context.setKey(pem, pass)
    }
    if (Array.isArray(key)) {
      for (const entry of key as unknown[]) {
        const given = entry as { pem?: unknown, passphrase?: unknown } | null | undefined
        setKey(given?.pem !== undefined ? given.pem : entry, given?.passphrase !== undefined ? given.passphrase : passphrase)
      }
    } else setKey(key, passphrase)
  }

  if (sigalgs !== undefined && sigalgs !== null) {
    checkString('sigalgs', sigalgs)
    if (sigalgs === '') throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', "The property 'options.sigalgs' is invalid. Received ''")
    context.setSigalgs(sigalgs)
  }

  if (privateKeyIdentifier !== undefined && privateKeyIdentifier !== null) {
    if (privateKeyEngine === undefined || privateKeyEngine === null) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.privateKeyEngine' is invalid. Received ${shown(privateKeyEngine)}`)
    }
    if (key) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.privateKeyIdentifier' is invalid. Received ${shown(privateKeyIdentifier)}`)
    if (typeof privateKeyIdentifier !== 'string') throw invalidOption('privateKeyIdentifier', 'of type string or one of null or undefined', privateKeyIdentifier)
    if (typeof privateKeyEngine !== 'string') throw invalidOption('privateKeyEngine', 'of type string or one of null or undefined', privateKeyEngine)
    throw engineRefusal()
  }

  checkString('ecdhCurve', ecdhCurve)
  context.setECDHCurve(ecdhCurve)

  if (dhparam !== undefined && dhparam !== null) {
    checkPemOption('dhparam', dhparam)
    context.setDHParam(dhparam === 'auto' || dhparam)
  }

  if (crl !== undefined && crl !== null) {
    addEach(crl, 'crl', (pem) => { context.addCRL(pem) })
  }

  if (sessionIdContext !== undefined && sessionIdContext !== null) {
    checkString('sessionIdContext', sessionIdContext)
    context.setSessionIdContext(sessionIdContext)
  }

  if (pfx !== undefined && pfx !== null) {
    const load = (bundle: unknown, pass: unknown): void => {
      if (pass !== undefined && pass !== null) context.loadPKCS12(bundle, pass)
      else context.loadPKCS12(bundle)
    }
    if (Array.isArray(pfx)) {
      for (const entry of pfx as unknown[]) {
        const given = entry as { buf?: unknown, passphrase?: unknown }
        load(given.buf || entry, given.passphrase || passphrase)
      }
    } else if (passphrase) load(pfx, passphrase)
    else load(pfx, undefined)
  }

  if (typeof clientCertEngine === 'string') throw engineRefusal()
  if (clientCertEngine !== undefined && clientCertEngine !== null) throw invalidOption('clientCertEngine', 'of type string or one of null or undefined', clientCertEngine)

  if (ticketKeys !== undefined && ticketKeys !== null) {
    if (!ArrayBuffer.isView(ticketKeys)) throw invalidOption('ticketKeys', 'an instance of Buffer, TypedArray, or DataView', ticketKeys)
    if (ticketKeys.byteLength !== 48) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.ticketKeys' must be exactly 48 bytes. Received ${ticketKeys.byteLength}`)
    }
    context.setTicketKeys(ticketKeys)
  }

  if (sessionTimeout !== undefined && sessionTimeout !== null) {
    if (typeof sessionTimeout !== 'number') throw invalidOption('sessionTimeout', 'of type number', sessionTimeout)
    if (!Number.isInteger(sessionTimeout)) throw outOfRangeError('options.sessionTimeout', 'an integer', sessionTimeout)
    if (sessionTimeout < 0 || sessionTimeout > MAX_INT32) throw outOfRangeError('options.sessionTimeout', `>= 0 && <= ${MAX_INT32}`, sessionTimeout)
    context.setSessionTimeout(sessionTimeout)
  }
}

/** Node's own error for a build with no engine support: an OpenSSL engine (a key or a client certificate held by one) does not exist in the browser. */
function engineRefusal (): Error & { code: string } {
  return codedError(Error, 'ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED', 'Custom engines not supported by this OpenSSL')
}

/**
 * `tls.createSecureContext([options])`: a SecureContext holding `options`, checked as Node checks them. A falsy
 * `options` is an empty one, and a context built with no `ca` trusts the built-in roots.
 */
export function createSecureContext (options?: unknown): SecureContextInstance {
  const given = (options || {}) as Record<string, unknown>
  const { honorCipherOrder, minVersion, maxVersion, secureProtocol } = given
  let secureOptions = given.secureOptions as number
  if (honorCipherOrder) secureOptions |= SSL_OP_CIPHER_SERVER_PREFERENCE
  const context = new SecureContext(secureProtocol, secureOptions, minVersion, maxVersion)
  configure(context.context, options || {})
  return context
}

/** Everything a SecureContext holds, for the shim's own TLS engine; undefined for what is not one. */
export function contextState (value: unknown): Readonly<ContextState> | undefined {
  const context = typeof value === 'object' && value !== null ? (value as { context?: unknown }).context : undefined
  return typeof context === 'object' && context !== null ? states.get(context) : undefined
}

/** What a connection can apply of a context, in the shapes `tls.connect`'s own options take, or why it cannot. */
export interface HeldCredentials {
  /**
   * What the context trusts, fixed when it was made: the PEM entries of its own `ca` (none: nothing); or, for a
   * context that trusts the default roots, the list `setDefaultCACertificates` had set then, as a connection sends it
   * (see `defaultCaOption`), which is undefined while none had been set and the browser's own store decides.
   */
  readonly ca: HeldPem[] | string | readonly string[] | undefined
  readonly cert: HeldPem | HeldPem[] | undefined
  readonly key: { pem: HeldPem, passphrase: string | undefined } | Array<{ pem: HeldPem, passphrase: string | undefined }> | undefined
  readonly pfx: { buf: Uint8Array, passphrase: string | undefined } | Array<{ buf: Uint8Array, passphrase: string | undefined }> | undefined
  /** The context trusts its own `ca` and the built-in roots at once. */
  readonly trustsCaAndRoots: boolean
  /** The list those roots stand as, when `setDefaultCACertificates` had set one. */
  readonly rootsCa: string | readonly string[] | undefined
}

function one<T> (values: T[]): T | T[] | undefined {
  return values.length <= 1 ? values[0] : values
}

/** What `value` holds, or undefined when it is not a SecureContext (Node's check is the same: its `context` is a native context). */
export function heldCredentials (value: unknown): HeldCredentials | undefined {
  const context = typeof value === 'object' && value !== null ? (value as { context?: unknown }).context : undefined
  const state = typeof context === 'object' && context !== null ? states.get(context) : undefined
  if (state === undefined) return undefined
  return {
    ca: state.roots && state.ca.length === 0 ? state.rootsCa : state.ca,
    cert: one(state.cert),
    key: one(state.key),
    pfx: one(state.pfx),
    trustsCaAndRoots: state.roots && state.ca.length > 0,
    rootsCa: state.rootsCa
  }
}

/** Node's `ERR_TLS_INVALID_CONTEXT`, thrown for a `secureContext` that is no SecureContext. */
export function invalidContext (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_TLS_INVALID_CONTEXT', 'context must be a SecureContext')
}
