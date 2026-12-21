// What `createSign(...).sign` and `createVerify(...).verify` do with a key of an Edwards or Montgomery curve in a page
// build. The unit tests reach Node's own Sign there (crypto-browserify resolves to its Node entry), so one program is
// bundled through the plugin, as an app's is, and run in a fresh Node that calls the shim's Sign and Verify and Node's
// own with the same keys: each call must fail the way Node's fails, with the same class, code, message and own members.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import { Buffer as PageBuffer } from 'buffer'
import shim from 'crypto'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:crypto')
const pem = (key) => key.export({ format: 'pem', type: key.type === 'private' ? 'pkcs8' : 'spki' })
const outcome = (run) => {
  try {
    const value = run()
    return { returned: typeof value === 'boolean' ? value : typeof value }
  } catch (error) {
    return { constructor: error.constructor === Error ? 'Error' : error.constructor.name, name: error.name, code: error.code, message: error.message, members: Object.keys(error) }
  }
}
const calls = (api, kind, keys) => {
  const priv = pem(keys.privateKey)
  const pub = pem(keys.publicKey)
  const signature = PageBuffer.alloc(64)
  const protectedPem = keys.privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'secret' })
  const privateJwk = keys.privateKey.export({ format: 'jwk' })
  const publicJwk = keys.publicKey.export({ format: 'jwk' })
  const privateDer = keys.privateKey.export({ format: 'der', type: 'pkcs8' })
  const publicDer = keys.publicKey.export({ format: 'der', type: 'spki' })
  const table = {
    'sign(private PEM)': () => api.createSign('sha256').update('data').sign(priv),
    'sign({ key: private PEM })': () => api.createSign('sha512').update('data').sign({ key: priv }),
    'sign(private PEM, hex)': () => api.createSign('sha256').update('data').sign(priv, 'hex'),
    'verify(public PEM)': () => api.createVerify('sha256').update('data').verify(pub, signature),
    'verify({ key: public PEM })': () => api.createVerify('RSA-SHA1').update('data').verify({ key: pub }, signature),
    'sign({ key: passphrase-protected PEM, passphrase })': () => api.createSign('sha256').update('data').sign({ key: protectedPem, passphrase: 'secret' }),
    'sign({ key: private JWK })': () => api.createSign('sha256').update('data').sign({ key: privateJwk, format: 'jwk' }),
    'sign({ key: PKCS#8 DER })': () => api.createSign('sha256').update('data').sign({ key: privateDer, format: 'der', type: 'pkcs8' }),
    'verify({ key: public JWK })': () => api.createVerify('sha256').update('data').verify({ key: publicJwk, format: 'jwk' }, signature),
    'verify({ key: private JWK })': () => api.createVerify('sha256').update('data').verify({ key: privateJwk, format: 'jwk' }, signature),
    'verify({ key: SPKI DER })': () => api.createVerify('sha256').update('data').verify({ key: publicDer, format: 'der', type: 'spki' }, signature),
    'verify({ key: public JWK }, signature of no type)': () => api.createVerify('sha256').update('data').verify({ key: publicJwk, format: 'jwk' }, 5),
    'verify(private PEM)': () => api.createVerify('sha256').update('data').verify(priv, signature),
    'verify(public PEM, signature of no type)': () => api.createVerify('sha256').update('data').verify(pub, 5),
    'verify(public PEM, string signature)': () => api.createVerify('sha256').update('data').verify(pub, 'AAAA', 'base64')
  }
  if (kind === 'ed25519' || kind === 'x25519') {
    const privateObject = shim.createPrivateKey(priv)
    const publicObject = shim.createPublicKey(pub)
    const objects = { 'sign(private KeyObject)': () => api.createSign('sha256').update('data').sign(privateObject), 'verify(public KeyObject)': () => api.createVerify('sha256').update('data').verify(publicObject, signature), 'sign(public KeyObject)': () => api.createSign('sha256').update('data').sign(publicObject) }
    if (api === real) {
      const realPrivate = keys.privateKey
      const realPublic = keys.publicKey
      Object.assign(table, { 'sign(private KeyObject)': () => api.createSign('sha256').update('data').sign(realPrivate), 'verify(public KeyObject)': () => api.createVerify('sha256').update('data').verify(realPublic, signature), 'sign(public KeyObject)': () => api.createSign('sha256').update('data').sign(realPublic) })
    } else {
      Object.assign(table, objects)
    }
  }
  return Object.fromEntries(Object.entries(table).map(([name, run]) => [name, outcome(run)]))
}
const out = {}
for (const kind of ['ed25519', 'ed448', 'x25519', 'x448']) {
  const keys = real.generateKeyPairSync(kind)
  out[kind] = { shim: calls(shim, kind, keys), real: calls(real, kind, keys) }
}
console.log(JSON.stringify(out))
`

type Outcome = Record<string, unknown>
let dir = ''
let out: Record<string, { shim: Record<string, Outcome>, real: Record<string, Outcome> }> = {}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-sign-curves-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    // A page has a `self` whose `crypto` the key generation reads its random bytes from; a fresh Node has none.
    banner: { js: 'globalThis.self = globalThis;' }
  })
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as typeof out
}, 240_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('createSign and createVerify with a key of an Edwards or Montgomery curve, in a page build', () => {
  it.each(['ed25519', 'ed448', 'x25519', 'x448'])('take %s keys in PEM, DER and JWK form alike: every call has an outcome, and none is a failure of the package', (kind) => {
    for (const [call, outcome] of Object.entries(out[kind]?.shim ?? {})) {
      expect(JSON.stringify(outcome), `${kind} ${call}`).not.toMatch(/unknown key id|Cannot read properties|Invalid JWK/)
    }
  })

  it.each(['ed25519', 'ed448', 'x25519', 'x448'])('fail with %s as Node\'s do, call for call: the class, the code, the message and the members of the error', (kind) => {
    expect(Object.keys(out[kind]?.shim ?? {})).toEqual(Object.keys(out[kind]?.real ?? {}))
    expect(out[kind]?.shim).toEqual(out[kind]?.real)
  })

  it('end an Ed25519 or Ed448 key with ERR_CRYPTO_UNSUPPORTED_OPERATION and an X25519 or X448 key with the OpenSSL error for the key type', () => {
    for (const kind of ['ed25519', 'ed448']) {
      expect(out[kind]?.shim['sign(private PEM)']).toEqual({ constructor: 'Error', name: 'Error', code: 'ERR_CRYPTO_UNSUPPORTED_OPERATION', message: 'Unsupported crypto operation', members: ['code'] })
      expect(out[kind]?.shim['verify(public PEM)']).toEqual(out[kind]?.shim['sign(private PEM)'])
    }
    for (const kind of ['x25519', 'x448']) {
      expect(out[kind]?.shim['sign(private PEM)']).toEqual({
        constructor: 'Error', name: 'Error', code: 'ERR_OSSL_EVP_OPERATION_NOT_SUPPORTED_FOR_THIS_KEYTYPE',
        message: 'error:03000096:digital envelope routines::operation not supported for this keytype', members: ['library', 'reason', 'code']
      })
    }
  })

  it('check the signature argument before the key, and the half of a KeyObject before its type', () => {
    expect(out.ed25519?.shim['verify(public PEM, signature of no type)']).toMatchObject({ constructor: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    expect(out.ed25519?.shim['sign(public KeyObject)']).toMatchObject({ constructor: 'TypeError', code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE' })
  })
})
