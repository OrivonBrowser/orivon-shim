// What `sign`, `verify` and `diffieHellman` give a page. The unit tests run them over Node's own hashes (crypto-browserify
// resolves to its Node entries there); a page's build hashes with the JavaScript packages and has its own `Buffer`. So
// one program is bundled through the plugin, as an app's is, and run in a fresh Node that reads the shim's `crypto` and
// Node's own side by side (`process.getBuiltinModule`, which the plugin leaves alone): each side's signature must be
// verified by the other, and the bytes that depend on nothing random must be Node's.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

// A page's `Buffer` global is the buffer package's class, which Orivon installs before an app's code runs; the program
// puts it in place first, as the crypto-page-build test does.
const PROGRAM = String.raw`
import { Buffer as PageBuffer } from 'buffer'
import shim from 'crypto'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:crypto')
const out = { ms: {} }
const hex = (value) => PageBuffer.from(value).toString('hex')
const time = (name, fn) => { const from = process.hrtime.bigint(); const value = fn(); out.ms[name] = Math.round(Number(process.hrtime.bigint() - from) / 1e5) / 10; return value }
const data = PageBuffer.from('a message to sign')
const PSS = real.constants.RSA_PKCS1_PSS_PADDING
const pem = (key) => key.export({ format: 'pem', type: key.type === 'private' ? 'pkcs8' : 'spki' })

const rsa = real.generateKeyPairSync('rsa', { modulusLength: 2048 })
out.rsa = {
  bytes: time('rsa sign', () => hex(shim.sign('sha256', data, pem(rsa.privateKey)))) === hex(real.sign('sha256', data, rsa.privateKey)),
  shimSignsRealVerifies: real.verify('sha256', data, rsa.publicKey, shim.sign('sha256', data, pem(rsa.privateKey))),
  realSignsShimVerifies: time('rsa verify', () => shim.verify('sha256', data, pem(rsa.publicKey), real.sign('sha256', data, rsa.privateKey))),
  tampered: shim.verify('sha256', PageBuffer.from('other'), pem(rsa.publicKey), real.sign('sha256', data, rsa.privateKey))
}
const pss = { padding: PSS, saltLength: 20 }
out.pss = {
  shimSignsRealVerifies: real.verify('sha256', data, { key: rsa.publicKey, ...pss }, time('pss sign', () => shim.sign('sha256', data, { key: pem(rsa.privateKey), ...pss }))),
  realSignsShimVerifies: shim.verify('sha256', data, { key: pem(rsa.publicKey), ...pss }, real.sign('sha256', data, { key: rsa.privateKey, ...pss }))
}

out.ec = {}
for (const namedCurve of ['P-256', 'P-384', 'P-521', 'secp256k1']) {
  const pair = real.generateKeyPairSync('ec', { namedCurve })
  const result = {}
  for (const dsaEncoding of ['der', 'ieee-p1363']) {
    result[dsaEncoding] = [
      real.verify('sha256', data, { key: pair.publicKey, dsaEncoding }, time(namedCurve + ' sign', () => shim.sign('sha256', data, { key: pem(pair.privateKey), dsaEncoding }))),
      time(namedCurve + ' verify', () => shim.verify('sha256', data, { key: pem(pair.publicKey), dsaEncoding }, real.sign('sha256', data, { key: pair.privateKey, dsaEncoding })))
    ]
  }
  out.ec[namedCurve] = result
}

const ed = real.generateKeyPairSync('ed25519')
out.ed = {
  bytes: time('ed25519 sign', () => hex(shim.sign(null, data, pem(ed.privateKey)))) === hex(real.sign(null, data, ed.privateKey)),
  realVerifies: real.verify(null, data, ed.publicKey, shim.sign(null, data, pem(ed.privateKey))),
  shimVerifies: time('ed25519 verify', () => shim.verify(null, data, pem(ed.publicKey), real.sign(null, data, ed.privateKey)))
}

const secret = (kind, options) => {
  const a = real.generateKeyPairSync(kind, options)
  const b = real.generateKeyPairSync(kind, options)
  const expected = hex(real.diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey }))
  return time(kind + ' dh', () => hex(shim.diffieHellman({ privateKey: shim.createPrivateKey(pem(a.privateKey)), publicKey: shim.createPublicKey(pem(b.publicKey)) }))) === expected
}
out.dh = { 'P-256': secret('ec', { namedCurve: 'P-256' }), 'P-521': secret('ec', { namedCurve: 'P-521' }), x25519: secret('x25519') }

const refusal = (side) => { try { side.sign('shake128', data, pem(rsa.privateKey)); return 'signed' } catch (error) { return [error.name, error.code] } }
out.refused = { shim: refusal(shim), real: refusal(real) }
out.callback = await new Promise((resolve) => {
  let order = ['call']
  shim.sign('sha256', data, pem(rsa.privateKey), (error, signature) => { order.push('callback'); resolve({ order, error, equal: hex(signature) === hex(real.sign('sha256', data, rsa.privateKey)) }) })
  order.push('returned')
})
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}
let inputs: string[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-sign-'))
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

describe('the signatures and key agreement a page build gets', () => {
  it('hash with the JavaScript packages, not with Node\'s crypto', () => {
    expect(inputs.some((input) => input.includes('node_modules/create-hash/browser.js'))).toBe(true)
    expect(inputs.some((input) => input.includes('node_modules/sha.js/'))).toBe(true)
  })

  it('sign and verify RSA PKCS#1 v1.5 as Node does, byte for byte', () => {
    expect(out.rsa).toEqual({ bytes: true, shimSignsRealVerifies: true, realSignsShimVerifies: true, tampered: false })
  })

  it('sign and verify RSA-PSS across the two sides', () => {
    expect(out.pss).toEqual({ shimSignsRealVerifies: true, realSignsShimVerifies: true })
  })

  it('sign and verify ECDSA on every curve, in DER and IEEE P1363, across the two sides', () => {
    const both = { der: [true, true], 'ieee-p1363': [true, true] }
    expect(out.ec).toEqual({ 'P-256': both, 'P-384': both, 'P-521': both, secp256k1: both })
  })

  it('sign Ed25519 as Node does, byte for byte, and verify across the two sides', () => {
    expect(out.ed).toEqual({ bytes: true, realVerifies: true, shimVerifies: true })
  })

  it('agree on Node\'s shared secret for EC and X25519 keys', () => {
    expect(out.dh).toEqual({ 'P-256': true, 'P-521': true, x25519: true })
  })

  it('refuse a digest that signs nothing as Node does', () => {
    const { shim, real } = out.refused as { shim: unknown, real: unknown }
    expect(shim).toEqual(real)
  })

  it('run the callback after the call has returned', () => {
    expect(out.callback).toEqual({ order: ['call', 'returned', 'callback'], error: null, equal: true })
  })

  it('take the time, in milliseconds, that the test prints', () => {
    const times = out.ms as Record<string, number>
    expect(Object.keys(times).length).toBeGreaterThan(10)
    for (const [name, ms] of Object.entries(times)) expect([name, Number.isFinite(ms)]).toEqual([name, true])
    console.info(JSON.stringify(times))
  })
})
