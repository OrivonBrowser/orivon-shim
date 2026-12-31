// What the table says of the `crypto` a page gets: its hashes, `pbkdf2Sync`, signatures, Diffie-Hellman and RSA are
// JavaScript packages (crypto-browserify's), where Node's are OpenSSL, so they are slower, they differ from Node's where
// the packages differ from OpenSSL, and what they compute matches Node's where the algorithm decides. Its ciphers are
// OpenSSL's own, compiled to WebAssembly.
// The page's build is the one a bundle gets through the plugin, so one program is bundled and run in a fresh Node, which
// reads the shim's `crypto` and Node's own side by side (`process.getBuiltinModule`, which the plugin leaves alone).

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

// A page's `Buffer` global is the buffer package's class, which Orivon installs before an app's code runs; a fresh Node has
// its own, which the packages would then mix with their own. The program puts the page's in place first.
const PROGRAM = String.raw`
import { Buffer as PageBuffer } from 'buffer'
import shim from 'crypto'
import tls from 'tls'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:crypto')
const out = {}
const attempt = (fn) => { try { return fn() } catch (error) { return { threw: String(error && error.message || error).slice(0, 80) } } }
const hex = (value) => Buffer.from(value).toString('hex')

// Hashes and Hmac: the digests are Node's, and the work is JavaScript.
out.digests = {}
for (const algorithm of ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'ripemd160']) {
  out.digests[algorithm] = [shim.createHash(algorithm).update('abc').digest('hex'), real.createHash(algorithm).update('abc').digest('hex')]
}
out.hmac = [shim.createHmac('sha256', 'k').update('abc').digest('hex'), real.createHmac('sha256', 'k').update('abc').digest('hex')]

// Slower: the same work on the same bytes.
const big = Buffer.alloc(8 * 1024 * 1024, 7)
const once = (fn) => { const from = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - from) / 1e6 }
// The best of three, so that a pause of the machine in one run does not decide.
const time = (fn) => Math.min(once(fn), once(fn), once(fn))
time(() => shim.createHash('sha256').update(big.subarray(0, 1024)).digest())
time(() => real.createHash('sha256').update(big.subarray(0, 1024)).digest())
out.hashMs = { shim: time(() => shim.createHash('sha256').update(big).digest()), real: time(() => real.createHash('sha256').update(big).digest()) }
out.pbkdf2Ms = { shim: time(() => shim.pbkdf2Sync('pw', 'salt', 20000, 32, 'sha256')), real: time(() => real.pbkdf2Sync('pw', 'salt', 20000, 32, 'sha256')) }
out.pbkdf2 = [hex(shim.pbkdf2Sync('pw', 'salt', 100, 32, 'sha256')), hex(real.pbkdf2Sync('pw', 'salt', 100, 32, 'sha256'))]

// Ciphers: Node's bytes, and Node's refusal of single DES.
const key = Buffer.alloc(32, 1)
const iv = Buffer.alloc(16, 2)
const seal = (api) => { const cipher = api.createCipheriv('aes-256-cbc', key, iv); return hex(Buffer.concat([cipher.update('hello world'), cipher.final()])) }
out.aesCbc = [seal(shim), seal(real)]
const gcm = (api) => { const cipher = api.createCipheriv('aes-256-gcm', key, iv.subarray(0, 12)); const body = Buffer.concat([cipher.update('hello world'), cipher.final()]); return hex(body) + hex(cipher.getAuthTag()) }
out.aesGcm = [gcm(shim), gcm(real)]
const tripleDes = (api) => { const cipher = api.createCipheriv('des-ede3-cbc', Buffer.alloc(24, 3), Buffer.alloc(8, 4)); return hex(Buffer.concat([cipher.update('hello world'), cipher.final()])) }
out.tripleDes = [tripleDes(shim), tripleDes(real)]
const singleDes = (api) => { const cipher = api.createCipheriv('des-cbc', Buffer.alloc(8, 3), Buffer.alloc(8, 4)); return hex(Buffer.concat([cipher.update('hello world'), cipher.final()])) }
out.singleDes = [attempt(() => singleDes(shim)), attempt(() => singleDes(real))]
const chacha = (api) => { const cipher = api.createCipheriv('chacha20-poly1305', Buffer.alloc(32), Buffer.alloc(12), { authTagLength: 16 }); const body = Buffer.concat([cipher.update('x'), cipher.final()]); return hex(body) + hex(cipher.getAuthTag()) }
out.chacha = [chacha(shim), chacha(real)]
const camellia = (api) => { const cipher = api.createCipheriv('camellia-128-cbc', key.subarray(0, 16), iv); return hex(Buffer.concat([cipher.update('hello world'), cipher.final()])) }
out.camellia = [camellia(shim), camellia(real)]
out.names = [shim.createCipheriv, shim.createDecipheriv, shim.getCiphers, shim.Cipheriv, shim.Decipheriv].map((made) => made.name)

// Signatures: ECDSA nonces are random, as Node's are; RSA-PSS and ieee-p1363 sign and verify across the two sides.
const { privateKey: ecPrivate, publicKey: ecPublic } = real.generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'sec1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const sign = (api) => hex(api.createSign('sha256').update('data').sign(ecPrivate))
out.ecdsa = { shim: [sign(shim), sign(shim)], real: [sign(real), sign(real)] }
out.ecdsaVerified = [shim.createVerify('sha256').update('data').verify(ecPublic, Buffer.from(out.ecdsa.real[0], 'hex')), real.createVerify('sha256').update('data').verify(ecPublic, Buffer.from(out.ecdsa.shim[0], 'hex'))]
const { privateKey: rsaPrivate, publicKey: rsaPublic } = real.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } })
out.rsaSign = [hex(shim.createSign('sha256').update('data').sign(rsaPrivate)) === hex(real.createSign('sha256').update('data').sign(rsaPrivate)), shim.createVerify('sha256').update('data').verify(rsaPublic, real.createSign('sha256').update('data').sign(rsaPrivate))]
const PSS = { key: rsaPrivate, padding: real.constants.RSA_PKCS1_PSS_PADDING }
out.pss = real.createVerify('sha256').update('data').verify({ ...PSS, key: rsaPublic }, shim.createSign('sha256').update('data').sign(PSS))
out.p1363 = { shim: shim.createSign('sha256').update('data').sign({ key: ecPrivate, dsaEncoding: 'ieee-p1363' }).length, real: real.createSign('sha256').update('data').sign({ key: ecPrivate, dsaEncoding: 'ieee-p1363' }).length }
out.p1363Verify = shim.createVerify('sha256').update('data').verify({ key: ecPublic, dsaEncoding: 'ieee-p1363' }, real.createSign('sha256').update('data').sign({ key: ecPrivate, dsaEncoding: 'ieee-p1363' }))
out.derExplicit = attempt(() => shim.createSign('sha256').update('data').sign({ key: ecPrivate, dsaEncoding: 'der' }).length > 64)

// Diffie-Hellman and ECDH.
const dhA = shim.getDiffieHellman('modp14'); dhA.generateKeys()
const dhB = real.getDiffieHellman('modp14'); dhB.generateKeys()
out.dh = hex(dhA.computeSecret(dhB.getPublicKey())) === hex(dhB.computeSecret(dhA.getPublicKey()))
// In a page build the class is the shim's own, and it reads and writes the encodings it is given.
const inText = shim.getDiffieHellman('modp14'); inText.generateKeys()
const otherText = real.getDiffieHellman('modp14'); otherText.generateKeys()
out.dhText = [attempt(() => inText.computeSecret(otherText.getPublicKey('hex'), 'hex', 'hex')), otherText.computeSecret(inText.getPublicKey('base64'), 'base64', 'hex')]
const ecdhShim = shim.createECDH('secp256k1'); ecdhShim.generateKeys()
const ecdhReal = real.createECDH('secp256k1'); ecdhReal.generateKeys()
out.ecdh = hex(ecdhShim.computeSecret(ecdhReal.getPublicKey())) === hex(ecdhReal.computeSecret(ecdhShim.getPublicKey()))
out.curves = real.getCurves().filter((name) => attempt(() => { shim.createECDH(name); return true }) === true)
out.curveCount = real.getCurves().length

// RSA: encrypt in one, decrypt in the other.
const sealed = shim.publicEncrypt(rsaPublic, Buffer.from('secret'))
out.rsaEncrypt = [real.privateDecrypt(rsaPrivate, sealed).toString(), shim.privateDecrypt(rsaPrivate, real.publicEncrypt(rsaPublic, Buffer.from('secret'))).toString()]
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}
let inputs: string[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, metafile: true, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    // A page has a `self` whose `crypto` the key generation reads its random bytes from; a fresh Node has none.
    banner: { js: 'globalThis.self = globalThis;' }
  })
  inputs = Object.keys(built.metafile.inputs)
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as Record<string, unknown>
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const pair = (name: string): unknown[] => out[name] as unknown[]

describe('the crypto a page build gets is JavaScript', () => {
  it('is made of the JavaScript packages, not of Node\'s crypto', () => {
    const has = (part: string): boolean => inputs.some((input) => input.includes(`node_modules/${part}`))
    for (const part of ['sha.js/', 'create-hash/browser.js', 'pbkdf2/lib/sync-browser.js', 'browserify-sign/', 'public-encrypt/', 'create-ecdh/', 'elliptic/']) {
      expect(has(part), part).toBe(true)
    }
  })

  it('hashes and Hmac give Node\'s digests for the seven algorithms the table names', () => {
    const digests = out.digests as Record<string, [string, string]>
    expect(Object.keys(digests)).toEqual(['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'ripemd160'])
    for (const [algorithm, [shim, real]] of Object.entries(digests)) expect(shim, algorithm).toBe(real)
    expect(pair('hmac')[0]).toBe(pair('hmac')[1])
  })

  it('hashing 8 MiB and a 20 000 round pbkdf2Sync take longer than Node\'s', () => {
    const hash = out.hashMs as { shim: number, real: number }
    const derive = out.pbkdf2Ms as { shim: number, real: number }
    // The table says 10 to 55 times slower for a hash and about 40 for pbkdf2Sync; a busy machine can make Node's look slow, so only the order is held.
    expect(hash.shim / hash.real).toBeGreaterThan(1)
    expect(derive.shim / derive.real).toBeGreaterThan(1)
  })

  it('Diffie-Hellman reads and writes its secrets in the encodings asked for', () => {
    const [ours, theirs] = pair('dhText')
    expect(ours).toBe(theirs)
  })

  it('pbkdf2Sync gives Node\'s key', () => {
    expect(pair('pbkdf2')[0]).toBe(pair('pbkdf2')[1])
  })
})

describe('ciphers', () => {
  it('AES in CBC and GCM, triple DES, Camellia and ChaCha20-Poly1305 give Node\'s bytes', () => {
    for (const name of ['aesCbc', 'aesGcm', 'tripleDes', 'camellia', 'chacha']) expect(pair(name)[0], name).toBe(pair(name)[1])
  })

  it('keeps Node\'s names for its functions and classes in a bundle that holds tls too', () => {
    expect(out.names).toEqual(['createCipheriv', 'createDecipheriv', 'getCiphers', 'Cipheriv', 'Decipheriv'])
  })

  it('refuses single DES as Node does', () => {
    const [shim, real] = pair('singleDes') as [{ threw?: string }, { threw?: string }]
    expect(real.threw).toMatch(/unsupported/)
    expect(shim).toEqual(real)
  })
})

describe('signatures', () => {
  it('two ECDSA signatures of the same data differ, as Node\'s do', () => {
    const { shim, real } = out.ecdsa as { shim: [string, string], real: [string, string] }
    expect(shim[0]).not.toBe(shim[1])
    expect(real[0]).not.toBe(real[1])
  })

  it('and each is verified by the other side', () => {
    expect(out.ecdsaVerified).toEqual([true, true])
  })

  it('RSA PKCS1 signs the same bytes as Node and verifies Node\'s', () => {
    expect(out.rsaSign).toEqual([true, true])
  })

  it('signs RSA-PSS and ieee-p1363 as Node verifies them, r and s 64 bytes', () => {
    expect(out.pss).toBe(true)
    expect(out.p1363).toEqual({ shim: 64, real: 64 })
  })

  it('verifies Node\'s ieee-p1363, and signs DER when the key says dsaEncoding der', () => {
    expect(out.p1363Verify).toBe(true)
    expect(out.derExplicit).toBe(true)
  })
})

describe('Diffie-Hellman, ECDH and RSA encryption', () => {
  it('agree with Node on a shared secret, with a group and with a curve', () => {
    expect(out.dh).toBe(true)
    expect(out.ecdh).toBe(true)
  })

  it('createECDH has six of the curves Node names, secp256k1 and P-256 among them', () => {
    expect(out.curves).toEqual(['prime192v1', 'prime256v1', 'secp224r1', 'secp256k1', 'secp384r1', 'secp521r1'])
    expect(out.curveCount).toBeGreaterThan(50)
  })

  it('publicEncrypt and privateDecrypt cross over with Node\'s', () => {
    expect(out.rsaEncrypt).toEqual(['secret', 'secret'])
  })
})
