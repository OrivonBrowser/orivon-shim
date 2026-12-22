// The digests of the `crypto` the plugin bundles, plain and minified, run in a fresh Node beside Node's own: the classes
// keep Node's names, `createHash` and `createHmac` give Node's bytes and errors, a hash is a stream, and `pbkdf2` derives.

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
import { createHash, createHmac, getHashes, hash as oneShot, pbkdf2, pbkdf2Sync, constants } from 'crypto'
import { Transform } from 'stream'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:crypto')
const RealTransform = process.getBuiltinModule('node:stream').Transform
const seen = (fn) => { try { return Buffer.from(fn()).toString('hex') } catch (error) { return error.name + ': ' + error.code + ': ' + error.message } }
const run = (api, Stream) => {
  const hash = api.createHash('sm3')
  return {
    names: [api.createHash.name, api.createHmac.name, api.getHashes.name, api.pbkdf2.name, api.pbkdf2Sync.name, api.hash.name, hash.constructor.name, api.createHmac('sha1', 'k').constructor.name, api.Hash.name, api.Hmac.name],
    classes: [hash instanceof api.Hash, hash instanceof Stream],
    digests: api.getHashes().map((name) => [name, seen(() => api.createHash(name).update('abc').digest()), seen(() => api.createHmac(name, 'k').update('abc').digest()), seen(() => api.pbkdf2Sync('p', 's', 2, 40, name))]),
    errors: [seen(() => api.createHash('nope')), seen(() => api.createHmac('nope', 'k')), seen(() => { const h = api.createHash('md5'); h.digest(); return h.digest() })],
    constants: Object.keys(api.constants).map((name) => [name, api.constants[name]])
  }
}
const streamed = (api) => new Promise((resolve) => {
  const stream = api.createHash('sha3-256')
  const chunks = []
  stream.on('data', (chunk) => chunks.push(chunk))
  stream.on('end', () => resolve(Buffer.concat(chunks).toString('hex')))
  stream.end('abc')
})
const derived = (api) => new Promise((resolve) => api.pbkdf2('p', 's', 3, 32, 'sha3-512', (error, key) => resolve(error === null ? Buffer.from(key).toString('hex') : error.message)))
const out = {
  named: [createHash === shim.createHash, createHmac === shim.createHmac, getHashes === shim.getHashes, pbkdf2 === shim.pbkdf2, pbkdf2Sync === shim.pbkdf2Sync, constants === shim.constants, oneShot === shim.hash],
  shim: { ...run(shim, Transform), streamed: await streamed(shim), derived: await derived(shim) },
  real: { ...run(real, RealTransform), streamed: await streamed(real), derived: await derived(real) }
}
console.log(JSON.stringify(out))
`

let dir = ''
const outputs: Record<string, { named: boolean[], shim: unknown, real: unknown }> = {}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-digests-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
      banner: { js: 'globalThis.self = globalThis;' }
    })
    const bundle = join(dir, minify ? 'minified.mjs' : 'plain.mjs')
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
    if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
    outputs[minify ? 'minified' : 'plain'] = JSON.parse(run.stdout) as { named: boolean[], shim: unknown, real: unknown }
  }
}, 180_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe.each(['plain', 'minified'])('the digests of a %s page build', (kind) => {
  it('are Node\'s, under Node\'s names', () => {
    const out = outputs[kind]!
    expect(out.shim).toEqual(out.real)
    expect(out.named).toEqual([true, true, true, true, true, true, true])
  })
})
