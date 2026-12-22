// A page build that names no `Buffer` has no global one, and some packages under `crypto-browserify` read it. A private
// key under a passphrase is exported, read back and used in such a bundle, run in a fresh Node whose `Buffer` global is
// taken away first.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import crypto from 'crypto'
const out = { noBuffer: typeof globalThis.Buffer }
const attempt = (name, fn) => { try { out[name] = fn() } catch (error) { out[name] = 'threw ' + error.message } }
const secret = { passphrase: 'pw' }

const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
for (const [type, format] of [['pkcs8', 'pem'], ['pkcs8', 'der'], ['sec1', 'pem']]) {
  for (const cipher of ['aes-128-cbc', 'aes-256-cbc', 'des-ede3-cbc']) {
    attempt(type + ' ' + format + ' ' + cipher, () => {
      const exported = ec.export({ type, format, cipher, ...secret })
      return crypto.createPrivateKey({ key: exported, format, type, ...secret }).asymmetricKeyType
    })
  }
}

for (const type of ['pkcs1', 'pkcs8']) {
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024, privateKeyEncoding: { type, format: 'pem', cipher: 'aes-256-cbc', ...secret } })
  const held = { key: rsa.privateKey, ...secret }
  attempt(type + ' encrypt', () => crypto.privateDecrypt(held, crypto.publicEncrypt(held, new Uint8Array([1, 2, 3]))).length)
  attempt(type + ' signature', () => crypto.publicDecrypt(held, crypto.privateEncrypt(held, new Uint8Array([1, 2, 3]))).length)
  attempt(type + ' sign', () => crypto.createSign('sha256').update('a').sign(held).length)
  attempt(type + ' wrong passphrase', () => crypto.privateDecrypt({ key: rsa.privateKey, passphrase: 'no' }, new Uint8Array(128)).length)
}
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-nobuffer-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    define: { global: 'globalThis' },
    banner: { js: 'globalThis.self = globalThis; delete globalThis.Buffer; globalThis.process = { env: {}, argv: [], version: "v24.11.1", versions: {}, nextTick: (f, ...a) => queueMicrotask(() => f(...a)), emitWarning () {}, on () {}, once () {}, emit () {}, listeners: () => [] };' }
  })
  const bundle = join(dir, 'bundle.js')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as Record<string, unknown>
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('a private key under a passphrase, in a bundle with no global Buffer', () => {
  it('runs with no Buffer global', () => {
    expect(out.noBuffer).toBe('undefined')
  })

  it('is exported and read back', () => {
    for (const [name, value] of Object.entries(out)) if (/ (pem|der) /.test(name)) expect(value, name).toBe('ec')
  })

  it('encrypts, decrypts and signs', () => {
    for (const type of ['pkcs1', 'pkcs8']) {
      expect([out[`${type} encrypt`], out[`${type} signature`], out[`${type} sign`]], type).toEqual([3, 3, 128])
      expect(out[`${type} wrong passphrase`], type).toMatch(/^threw .*bad decrypt/)
    }
  })
})
