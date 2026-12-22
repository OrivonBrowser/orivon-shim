// Ed448, ML-DSA, ML-KEM and SLH-DSA in the `crypto` a page gets: the plugin's bundle, run in a fresh Node, so a subpath
// of `@noble/curves` or `@noble/post-quantum` that does not resolve, or a registration a minified build drops, is found here.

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
import { subtle, generateKeyPairSync, sign, verify, encapsulate, decapsulate, KeyObject } from 'crypto'
globalThis.Buffer = PageBuffer
const out = {}
const data = new Uint8Array(3)
for (const type of ['ed448', 'ml-dsa-44', 'slh-dsa-sha2-128f']) {
  const { publicKey, privateKey } = generateKeyPairSync(type)
  out[type] = verify(null, data, publicKey, sign(null, data, privateKey))
}
const kem = generateKeyPairSync('ml-kem-768')
const made = encapsulate(kem.publicKey)
out.kem = Buffer.from(decapsulate(kem.privateKey, made.ciphertext)).equals(made.sharedKey)
const pair = await subtle.generateKey('ML-DSA-65', true, ['sign', 'verify'])
out.subtle = await subtle.verify('ML-DSA-65', pair.publicKey, await subtle.sign('ML-DSA-65', pair.privateKey, data), data)
out.object = KeyObject.from(pair.privateKey).asymmetricKeyType
out.back = kem.publicKey.toCryptoKey('ML-KEM-768', true, ['encapsulateBits']).algorithm.name
const a = await subtle.generateKey('X448', false, ['deriveBits'])
const b = await subtle.generateKey('X448', false, ['deriveBits'])
out.x448 = (await subtle.deriveBits({ name: 'X448', public: b.publicKey }, a.privateKey)).byteLength
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-webcrypto-pq-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, minify: true, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    banner: { js: 'globalThis.self = globalThis;' }
  })
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(-800)}`)
  out = JSON.parse(run.stdout) as Record<string, unknown>
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('the Edwards and post-quantum keys of a page build', () => {
  it('sign, encapsulate and pass between KeyObject and CryptoKey', () => {
    expect(out).toEqual({ ed448: true, 'ml-dsa-44': true, 'slh-dsa-sha2-128f': true, kem: true, subtle: true, object: 'ml-dsa-65', back: 'ML-KEM-768', x448: 56 })
  })
})
