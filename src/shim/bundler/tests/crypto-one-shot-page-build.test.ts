// The `crypto` members of the one-shot, comparison, ECDH and OpenSSL-state files, in the build a page gets: `hash` over the
// JavaScript `createHash`, the ECDH class over elliptic, and `getCipherInfo` for the names the JavaScript `createCipheriv`
// lists. One program is bundled through the plugin and run in a fresh Node, which reads the shim's `crypto` and Node's own
// side by side (`process.getBuiltinModule`, which the plugin leaves alone), as `crypto-page-build.test.ts` does.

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
import * as named from 'crypto'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:crypto')
const out = {}
const attempt = (fn) => { try { return { returned: fn() } } catch (error) { return { threw: [error && error.constructor && error.constructor.name, error && error.code, String(error && error.message || error)] } } }
const hex = (value) => Buffer.from(value).toString('hex')

// hash: the digests the page's createHash computes, in each encoding, and the algorithms it does not have.
out.hashDigests = {}
for (const algorithm of ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'ripemd160', 'rmd160', 'SHA256']) {
  out.hashDigests[algorithm] = ['hex', 'base64', 'base64url', 'latin1', undefined].map((encoding) => [attempt(() => shim.hash(algorithm, 'abc', encoding)), attempt(() => real.hash(algorithm, 'abc', encoding))])
}
out.hashBuffer = [hex(shim.hash('sha256', Buffer.from('abc'), 'buffer')), hex(real.hash('sha256', Buffer.from('abc'), 'buffer'))]
out.hashViews = [shim.hash('sha1', new Uint16Array([1, 2])), real.hash('sha1', new Uint16Array([1, 2]))]
out.hashLength = [16, 4, 0].map((outputLength) => [attempt(() => shim.hash('md5', 'abc', { outputLength })), attempt(() => real.hash('md5', 'abc', { outputLength }))])
out.hashUnknown = ['nope', 'sha3-256', 'shake128', 'sha512-256', 'blake2b512', 'sha-256', 'RSA-SHA256', 'md5-sha1'].map((algorithm) => [algorithm, attempt(() => shim.hash(algorithm, 'abc')), attempt(() => real.hash(algorithm, 'abc')).threw ? 'Node throws' : 'Node answers'])

// ECDH: the six curves, keys and secrets crossing over with Node's, and the class's shape.
out.curves = shim.getCurves()
out.ecdh = {}
for (const curve of shim.getCurves()) {
  const mine = shim.createECDH(curve)
  const theirs = real.createECDH(curve)
  mine.generateKeys()
  theirs.generateKeys()
  const fromMine = mine.computeSecret(theirs.getPublicKey())
  const fromTheirs = theirs.computeSecret(mine.getPublicKey())
  const pair = real.createECDH(curve)
  pair.setPrivateKey(mine.getPrivateKey())
  out.ecdh[curve] = {
    agree: hex(fromMine) === hex(fromTheirs),
    keyKept: hex(pair.getPublicKey()) === hex(mine.getPublicKey()),
    compressed: hex(pair.getPublicKey(null, 'compressed')) === hex(mine.getPublicKey(null, 'compressed')),
    hybrid: hex(pair.getPublicKey(null, 'hybrid')) === hex(mine.getPublicKey(null, 'hybrid')),
    converted: hex(shim.ECDH.convertKey(theirs.getPublicKey(), curve, undefined, undefined, 'compressed')) === hex(real.ECDH.convertKey(theirs.getPublicKey(), curve, undefined, undefined, 'compressed'))
  }
}
out.ecdhShape = {
  instance: shim.createECDH('secp256k1') instanceof shim.ECDH,
  named: named.ECDH === shim.ECDH && named.createECDH === shim.createECDH && named.getCurves === shim.getCurves,
  name: shim.ECDH.name,
  withoutNew: shim.ECDH('prime256v1') instanceof shim.ECDH
}
out.ecdhRefusals = ['ed25519', 'secp256r1', 'foo', 'secp192k1'].map((curve) => [curve, attempt(() => shim.createECDH(curve)).threw?.[2].slice(0, 70), attempt(() => real.createECDH(curve)).threw?.[2]])

// getCipherInfo: every name the page's createCipheriv lists has Node's answer, every other name has none.
out.cipherNames = shim.getCiphers().length
out.cipherInfo = shim.getCiphers().filter((name) => JSON.stringify(shim.getCipherInfo(name)) !== JSON.stringify(real.getCipherInfo(name)))
out.cipherInfoMissing = shim.getCiphers().filter((name) => shim.getCipherInfo(name) === undefined)
out.cipherUnlisted = ['aes-128-xts', 'chacha20-poly1305', 'camellia-128-cbc', 'nope'].map((name) => shim.getCipherInfo(name))
out.cipherUsable = shim.getCiphers().every((name) => {
  const info = shim.getCipherInfo(name)
  const cipher = shim.createCipheriv(name, Buffer.alloc(info.keyLength, 1), Buffer.alloc(info.ivLength ?? 0, 2))
  return Buffer.concat([cipher.update('hello world'), cipher.final()]).length > 0
})

// timingSafeEqual and the OpenSSL state.
out.timing = [shim.timingSafeEqual(Buffer.from('abc'), Buffer.from('abc')), shim.timingSafeEqual(Buffer.from('abc'), Buffer.from('abd')), attempt(() => shim.timingSafeEqual(Buffer.from('abc'), Buffer.from('ab'))).threw?.[1]]
out.state = { fips: shim.getFips(), heap: shim.secureHeapUsed(), engine: attempt(() => shim.setEngine('foo')).threw?.[1], fipsOn: attempt(() => shim.setFips(true)).threw?.[0] }
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}
let inputs: string[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-one-shot-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, metafile: true, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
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

describe('hash in the page\'s build', () => {
  it('runs over the JavaScript createHash and gives Node\'s digest, in every encoding, for the seven algorithms and their aliases', () => {
    expect(inputs.some((input) => input.includes('node_modules/create-hash/browser.js'))).toBe(true)
    const digests = out.hashDigests as Record<string, Array<[unknown, unknown]>>
    expect(Object.keys(digests)).toHaveLength(9)
    for (const [algorithm, pairs] of Object.entries(digests)) {
      for (const [shim, node] of pairs) expect(shim, algorithm).toEqual(node)
    }
    expect((out.hashBuffer as string[])[0]).toBe((out.hashBuffer as string[])[1])
    expect((out.hashViews as string[])[0]).toBe((out.hashViews as string[])[1])
  })

  it('takes an output length only when it is the digest\'s own, and Node says as much for the others', () => {
    const [full, short, none] = out.hashLength as Array<[Record<string, unknown>, Record<string, unknown>]>
    expect(full?.[0]).toEqual(full?.[1])
    expect(short?.[0]).toEqual(short?.[1])
    expect(none?.[0]).toEqual(none?.[1])
    expect(short?.[0]?.threw).toEqual(['Error', null, 'Output length 4 is invalid for md5, which does not support XOF'])
  })

  it('says an algorithm createHash lacks is not supported, in the words Node uses for a name it does not know', () => {
    const unknown = out.hashUnknown as Array<[string, { threw: [string, null, string] }, string]>
    expect(unknown.map(([algorithm]) => algorithm)).toEqual(['nope', 'sha3-256', 'shake128', 'sha512-256', 'blake2b512', 'sha-256', 'RSA-SHA256', 'md5-sha1'])
    for (const [algorithm, shim, node] of unknown) {
      expect(shim.threw, algorithm).toEqual(['Error', null, `Digest method ${algorithm} is not supported`])
      // The names Node has and the page does not: the difference the support table's note names.
      expect(node, algorithm).toBe(algorithm === 'nope' ? 'Node throws' : 'Node answers')
    }
  })
})

describe('ECDH in the page\'s build', () => {
  it('is made of elliptic, and has the six curves, sorted', () => {
    expect(inputs.some((input) => input.includes('node_modules/elliptic/'))).toBe(true)
    expect(out.curves).toEqual(['prime192v1', 'prime256v1', 'secp224r1', 'secp256k1', 'secp384r1', 'secp521r1'])
  })

  it('agrees with Node on the secret both ways, keeps a private key as Node does, and converts a key as Node does, for every curve', () => {
    const results = out.ecdh as Record<string, Record<string, boolean>>
    for (const curve of out.curves as string[]) expect(results[curve], curve).toEqual({ agree: true, keyKept: true, compressed: true, hybrid: true, converted: true })
  })

  it('is the class createECDH makes, by name and by default export, named ECDH, callable without new', () => {
    expect(out.ecdhShape).toEqual({ instance: true, named: true, name: 'ECDH', withoutNew: true })
  })

  it('names a curve OpenSSL has and the page lacks, and gives Node\'s error for a name no curve has', () => {
    const refusals = out.ecdhRefusals as Array<[string, string, string | null]>
    expect(refusals.map(([curve, shim]) => [curve, shim])).toEqual([
      ['ed25519', 'Invalid EC curve name'], ['secp256r1', 'Invalid EC curve name'], ['foo', 'Invalid EC curve name'],
      ['secp192k1', 'orivon-node-shim: crypto.createECDH does not have the curve secp192k1: it has prime192v1, prime256v1, secp224r1, secp256k1, secp384r1, secp521r1.'.slice(0, 70)]
    ])
    expect(refusals[0]?.[2]).toBe('Invalid EC curve name')
    // Node takes the curve, so it throws nothing.
    expect(refusals[3]?.[2]).toBeNull()
  })
})

describe('getCipherInfo in the page\'s build', () => {
  it('answers, as Node does, for each of the 35 names the JavaScript getCiphers lists, and each can be used', () => {
    expect(out.cipherNames).toBe(35)
    expect(out.cipherInfo).toEqual([])
    expect(out.cipherInfoMissing).toEqual([])
    expect(out.cipherUsable).toBe(true)
  })

  it('has no answer for a cipher the page cannot run, where Node has one', () => {
    expect(out.cipherUnlisted).toEqual([null, null, null, null])
  })
})

describe('the other members in the page\'s build', () => {
  it('compare, report no FIPS, no secure heap and no engine, and refuse FIPS on by name', () => {
    expect(out.timing).toEqual([true, false, 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH'])
    expect(out.state).toEqual({ fips: 0, heap: { total: 0, used: 0, utilization: null, min: 2 }, engine: 'ERR_CRYPTO_ENGINE_UNKNOWN', fipsOn: 'OrivonShimError' })
  })
})
