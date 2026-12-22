// The `crypto.subtle` a page gets: the `crypto` the plugin bundles, run in a fresh Node, so a subpath of a package
// that does not resolve, an import cycle or a name esbuild renames is found here.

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
import shim, { webcrypto, subtle, KeyObject, createSecretKey } from 'crypto'
import { types } from 'util'
globalThis.Buffer = PageBuffer
const hex = (value) => Buffer.from(value).toString('hex')
const out = {}
out.same = shim.webcrypto === webcrypto && shim.subtle === subtle && webcrypto.subtle === subtle
const key = await subtle.importKey('raw-secret', new Uint8Array(32), 'ChaCha20-Poly1305', true, ['encrypt'])
out.names = [webcrypto.constructor.name, subtle.constructor.name, key.constructor.name]
out.tags = [webcrypto, subtle, key].map((value) => Object.prototype.toString.call(value))
out.brand = [key instanceof CryptoKey, types.isCryptoKey(key)]
out.object = KeyObject.from(key).export().length
out.made = createSecretKey(new Uint8Array(32)).toCryptoKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign']).algorithm.length
out.chacha = hex(await subtle.encrypt({ name: 'ChaCha20-Poly1305', iv: new Uint8Array(12) }, key, new Uint8Array(4)))
out.sha3 = hex(await subtle.digest('SHA3-256', new Uint8Array(3)))
const kmac = await subtle.importKey('raw-secret', new Uint8Array(32), 'KMAC256', false, ['sign'])
out.kmac = hex(await subtle.sign({ name: 'KMAC256', length: 128 }, kmac, new Uint8Array(3)))
const password = await subtle.importKey('raw-secret', new Uint8Array(16), 'Argon2id', false, ['deriveBits'])
out.argon2 = hex(await subtle.deriveBits({ name: 'Argon2id', nonce: new Uint8Array(16), parallelism: 1, memory: 16, passes: 1 }, password, 128))
const ocb = await subtle.generateKey({ name: 'AES-OCB', length: 192 }, false, ['encrypt', 'decrypt'])
const sealed = await subtle.encrypt({ name: 'AES-OCB', iv: new Uint8Array(12) }, ocb, new Uint8Array(20))
out.ocb = (await subtle.decrypt({ name: 'AES-OCB', iv: new Uint8Array(12) }, ocb, sealed)).byteLength
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-webcrypto-'))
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

describe('crypto.subtle of a page build', () => {
  it('keeps Node\'s names, tags and brand in a minified bundle', () => {
    expect(out.same).toBe(true)
    expect(out.names).toEqual(['Crypto', 'SubtleCrypto', 'CryptoKey'])
    expect(out.tags).toEqual(['[object Crypto]', '[object SubtleCrypto]', '[object CryptoKey]'])
    expect(out.brand).toEqual([true, true])
    expect(out.object).toBe(32)
    expect(out.made).toBe(256)
  })

  it('computes what the platform does not', () => {
    for (const name of ['chacha', 'sha3', 'kmac', 'argon2']) expect(out[name], name).toMatch(/^[0-9a-f]{32,}$/)
    expect(out.ocb).toBe(20)
  })
})
