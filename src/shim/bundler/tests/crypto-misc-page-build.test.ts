// What `Certificate`, `encapsulate` and `decapsulate` give a page. The unit tests run them over Node's own hashes
// (crypto-browserify resolves to its Node entries there); a page's build hashes with the JavaScript packages and has its own
// `Buffer`. So one program is bundled through the plugin, as an app's is, and run in a fresh Node that reads the shim's
// `crypto` and Node's own side by side (`process.getBuiltinModule`, which the plugin leaves alone): a SPKAC is answered as
// Node answers it, and a key encapsulated by either side is decapsulated by the other, with the same shared key.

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
const out = { ms: {} }
const hex = (value) => PageBuffer.from(value).toString('hex')
const time = (name, fn) => { const from = process.hrtime.bigint(); const value = fn(); out.ms[name] = Math.round(Number(process.hrtime.bigint() - from) / 1e5) / 10; return value }
const pem = (key) => key.export({ format: 'pem', type: key.type === 'private' ? 'pkcs8' : 'spki' })

// ---- Certificate
const length = (size) => { if (size < 128) return PageBuffer.from([size]); const bytes = []; for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 255); return PageBuffer.from([128 | bytes.length, ...bytes]) }
const element = (tag, body) => PageBuffer.concat([PageBuffer.from([tag]), length(body.length), body])
const seq = (...parts) => element(0x30, PageBuffer.concat(parts))
const oid = (text) => { const [a, b, ...rest] = text.split('.').map(Number); const bytes = [a * 40 + b]; for (const part of rest) { const group = [part & 127]; for (let more = part >> 7; more > 0; more >>= 7) group.unshift((more & 127) | 128); bytes.push(...group) } return element(6, PageBuffer.from(bytes)) }
const nul = element(5, PageBuffer.alloc(0))
const spkacOf = (pair, signatureOid, sign, parameters, challenge) => {
  const signed = seq(pair.publicKey.export({ format: 'der', type: 'spki' }), element(22, PageBuffer.from(challenge, 'latin1')))
  return seq(signed, seq(oid(signatureOid), parameters), element(3, PageBuffer.concat([PageBuffer.from([0]), sign(signed)]))).toString('base64')
}
const rsa = real.generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = real.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const ed = real.generateKeyPairSync('ed25519')
const spkacs = {
  rsa: spkacOf(rsa, '1.2.840.113549.1.1.11', (m) => real.sign('sha256', m, rsa.privateKey), nul, 'caf\xe9'),
  ecdsa: spkacOf(ec, '1.2.840.10045.4.3.2', (m) => real.sign('sha256', m, ec.privateKey), PageBuffer.alloc(0), 'challenge'),
  ed25519: spkacOf(ed, '1.3.101.112', (m) => real.sign(null, m, ed.privateKey), PageBuffer.alloc(0), 'challenge')
}
spkacs.tampered = (() => { const bytes = PageBuffer.from(spkacs.rsa, 'base64'); bytes[bytes.length - 5] ^= 1; return bytes.toString('base64') })()
out.certificate = {}
for (const [name, text] of Object.entries(spkacs)) {
  const mine = time('spkac ' + name, () => [shim.Certificate.verifySpkac(text), hex(shim.Certificate.exportChallenge(text)), String(shim.Certificate.exportPublicKey(text))])
  const theirs = [real.Certificate.verifySpkac(text), hex(real.Certificate.exportChallenge(text)), String(real.Certificate.exportPublicKey(text))]
  out.certificate[name] = { same: JSON.stringify(mine) === JSON.stringify(theirs), verifies: mine[0] }
}
out.instance = new shim.Certificate().verifySpkac(spkacs.rsa)
out.certificateRefused = (() => { try { shim.Certificate.verifySpkac(spkacOf(rsa, '2.16.840.1.101.3.4.3.14', (m) => real.sign('sha3-256', m, rsa.privateKey), nul, 'x')) } catch (error) { return [error.name, error.api] } })()

// ---- encapsulate and decapsulate
const pairs = {
  rsa: real.generateKeyPairSync('rsa', { modulusLength: 1024 }),
  'P-256': real.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  'P-384': real.generateKeyPairSync('ec', { namedCurve: 'P-384' }),
  'P-521': real.generateKeyPairSync('ec', { namedCurve: 'P-521' }),
  x25519: real.generateKeyPairSync('x25519')
}
out.kem = {}
for (const [name, pair] of Object.entries(pairs)) {
  const mine = time(name + ' encapsulate', () => shim.encapsulate(pem(pair.publicKey)))
  const theirs = real.encapsulate(pair.publicKey)
  out.kem[name] = {
    realDecapsulatesShim: hex(real.decapsulate(pair.privateKey, mine.ciphertext)) === hex(mine.sharedKey),
    shimDecapsulatesReal: time(name + ' decapsulate', () => hex(shim.decapsulate(pem(pair.privateKey), theirs.ciphertext))) === hex(theirs.sharedKey),
    sizes: [mine.sharedKey.length, mine.ciphertext.length].join() === [theirs.sharedKey.length, theirs.ciphertext.length].join()
  }
}
out.kemRefused = (() => { try { shim.decapsulate(pem(pairs.rsa.privateKey), PageBuffer.alloc(3)) } catch (error) { return [error.name, error.code, error.message] } })()
out.callback = await new Promise((resolve) => {
  const order = ['call']
  shim.encapsulate(pem(pairs['P-256'].publicKey), (error, made) => { order.push('callback'); resolve({ order, error, equal: hex(real.decapsulate(pairs['P-256'].privateKey, made.ciphertext)) === hex(made.sharedKey) }) })
  order.push('returned')
})
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}
let inputs: string[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-misc-'))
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
}, 240_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('the SPKAC and key encapsulation calls a page build gets', () => {
  it('hash with the JavaScript packages, not with Node\'s crypto', () => {
    expect(inputs.some((input) => input.includes('node_modules/create-hash/browser.js'))).toBe(true)
    expect(inputs.some((input) => input.includes('node_modules/sha.js/'))).toBe(true)
  })

  it('answer a SPKAC of each signature kind as Node does, and a tampered one with false', () => {
    expect(out.certificate).toEqual({
      rsa: { same: true, verifies: true }, ecdsa: { same: true, verifies: true }, ed25519: { same: true, verifies: true }, tampered: { same: true, verifies: false }
    })
    expect(out.instance).toBe(true)
  })

  it('refuse a signature digest the page does not compute by name', () => {
    expect(out.certificateRefused).toEqual(['OrivonShimError', 'crypto.Certificate.verifySpkac'])
  })

  it('encapsulate for RSA, P-256, P-384, P-521 and X25519 keys so that Node decapsulates, and decapsulate what Node encapsulates', () => {
    const both = { realDecapsulatesShim: true, shimDecapsulatesReal: true, sizes: true }
    expect(out.kem).toEqual({ rsa: both, 'P-256': both, 'P-384': both, 'P-521': both, x25519: both })
  })

  it('fail a decapsulation as Node does', () => {
    expect(out.kemRefused).toEqual(['Error', 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to perform decapsulation'])
  })

  it('run the callback after the call has returned', () => {
    expect(out.callback).toEqual({ order: ['call', 'returned', 'callback'], error: null, equal: true })
  })

  it('take the time, in milliseconds, that the test prints', () => {
    const times = out.ms as Record<string, number>
    expect(Object.keys(times).length).toBeGreaterThan(8)
    for (const [name, ms] of Object.entries(times)) expect([name, Number.isFinite(ms)]).toEqual([name, true])
    console.info(JSON.stringify(times))
  })
})
