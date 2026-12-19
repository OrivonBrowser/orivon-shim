// The key derivation a page gets: `hkdf`, `scrypt` and `argon2` of the `crypto` the plugin bundles, run in a fresh Node
// beside Node's own, so a package that works under vitest and not in a bundle (a subpath its `exports` hides, an import
// cycle) is found here. The page's `Buffer` is put in place first, as crypto-page-build.test.ts does.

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
import shim, { argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync } from 'crypto'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:crypto')
const hex = (value) => Buffer.from(value).toString('hex')
const asked = (api, name, ...args) => new Promise((resolve) => api[name](...args, (error, value) => resolve(error === null ? hex(value) : String(error.message))))
const attempt = (fn) => { try { return hex(fn()) } catch (error) { return error.name + ': ' + error.message.slice(0, 80) } }
const parameters = { message: 'password', nonce: 'saltsalt', parallelism: 2, tagLength: 32, memory: 32, passes: 2 }
const out = {}
out.named = [hkdf, hkdfSync, scrypt, scryptSync, argon2, argon2Sync].every((fn, index) => fn === [shim.hkdf, shim.hkdfSync, shim.scrypt, shim.scryptSync, shim.argon2, shim.argon2Sync][index])
out.hkdfSync = ['sha256', 'sha3-256', 'blake2b512', 'ripemd160', 'md5'].map((digest) => [attempt(() => hkdfSync(digest, 'key', 'salt', 'info', 42)), attempt(() => real.hkdfSync(digest, 'key', 'salt', 'info', 42))])
out.hkdf = await Promise.all(['sha256', 'sha512', 'sha224', 'sha3-512'].map(async (digest) => [await asked(shim, 'hkdf', digest, 'key', 'salt', 'info', 42), await asked(real, 'hkdf', digest, 'key', 'salt', 'info', 42)]))
out.scrypt = [attempt(() => scryptSync('pw', 'salt', 48, { N: 1024, r: 8, p: 2 })), attempt(() => real.scryptSync('pw', 'salt', 48, { N: 1024, r: 8, p: 2 }))]
out.scryptCallback = [await asked(shim, 'scrypt', 'pw', 'salt', 48, { N: 1024, r: 8, p: 2 }), await asked(real, 'scrypt', 'pw', 'salt', 48, { N: 1024, r: 8, p: 2 })]
out.argon2 = ['argon2d', 'argon2i', 'argon2id'].map((type) => [attempt(() => argon2Sync(type, parameters)), attempt(() => real.argon2Sync(type, parameters))])
out.argon2Callback = [await asked(shim, 'argon2', 'argon2id', parameters), await asked(real, 'argon2', 'argon2id', parameters)]
out.errors = [
  attempt(() => scryptSync('pw', 'salt', 16, { N: 3 })), attempt(() => hkdfSync('nope', 'key', 'salt', 'info', 8)), attempt(() => argon2Sync('argon2x', parameters))
]
out.realErrors = [
  attempt(() => real.scryptSync('pw', 'salt', 16, { N: 3 })), attempt(() => real.hkdfSync('nope', 'key', 'salt', 'info', 8)), attempt(() => real.argon2Sync('argon2x', parameters))
]
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}
let inputs: string[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-kdf-'))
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

const pairs = (name: string): Array<[string, string]> => out[name] as Array<[string, string]>

describe('the key derivation of a page build', () => {
  it('is made of @noble/hashes, not of Node\'s crypto, and its named exports are the default export\'s members', () => {
    for (const part of ['hkdf.js', 'scrypt.js', 'argon2.js']) expect(inputs.some((input) => input.includes(`node_modules/@noble/hashes/${part}`)), part).toBe(true)
    expect(out.named).toBe(true)
  })

  it('derives the keys Node derives, by hkdfSync for five digests and by hkdf for four', () => {
    for (const [shim, real] of [...pairs('hkdfSync'), ...pairs('hkdf')]) {
      expect(shim).toMatch(/^[0-9a-f]{84}$/)
      expect(shim).toBe(real)
    }
  })

  it('derives the key Node derives, by scrypt and scryptSync', () => {
    expect((out.scrypt as string[])[0]).toMatch(/^[0-9a-f]{96}$/)
    expect((out.scrypt as string[])[0]).toBe((out.scrypt as string[])[1])
    expect((out.scryptCallback as string[])[0]).toBe((out.scrypt as string[])[1])
  })

  it('derives the tags Node derives, by argon2Sync for each variant and by argon2', () => {
    for (const [shim, real] of pairs('argon2')) {
      expect(shim).toMatch(/^[0-9a-f]{64}$/)
      expect(shim).toBe(real)
    }
    expect((out.argon2Callback as string[])[0]).toBe((out.argon2Callback as string[])[1])
  })

  it('throws what Node throws for a cost, a digest and an algorithm that are not Node\'s', () => {
    expect(out.errors).toEqual(out.realErrors)
    expect((out.errors as string[])[1]).toBe('TypeError: Invalid digest: nope')
  })
})
