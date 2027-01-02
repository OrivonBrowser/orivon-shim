// What emnapi is given in a page's bundle (napi-runtime.ts): no `process`, by which it would take the page for Node and
// speak to its threads as Node's, and the shim's `Buffer`, which the values a napi-rs call returns are made from.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { napiHalfFor, napiParents, napiResolveFrom, napiRuntimeSource } from '../napi-runtime.js'

// emnapi's own declaration, which spans lines, and a name only emnapi holds.
const SEES_NODE = "const ENVIRONMENT_IS_NODE = typeof process === 'object' && process !== null &&\n  typeof process.versions === 'object' &&\n  typeof process.versions.node === 'string';\nexport const seesNode = ENVIRONMENT_IS_NODE // emnapi\n"

const FILES: Record<string, string> = {
  'node_modules/@emnapi/core/index.js': SEES_NODE,
  'node_modules/@emnapi/wasi-threads/index.js': SEES_NODE,
  'node_modules/@emnapi/runtime/index.js': "export const Made = typeof Buffer === 'function' ? Buffer : undefined // emnapi\nexport const version = 'shared'\n",
  // A file that is not emnapi asks the same and is answered as the realm is.
  'node_modules/other/index.js': "export const seesNode = typeof process === 'object' && typeof process.versions.node === 'string'\n",
  // A package that carries a copy of emnapi in a file of its own.
  'node_modules/carries/index.js': SEES_NODE,
  // A package's WebAssembly half that npm gave a runtime of its own, beside the one its loader runs on.
  'node_modules/half-wasm32-wasi/index.js': "export { version } from '@emnapi/runtime'\n",
  'node_modules/half-wasm32-wasi/node_modules/@emnapi/runtime/index.js': "export const version = 'its own'\n",
  'node_modules/@napi-rs/wasm-runtime/index.js': 'export default 0\n',
  // A napi-rs package with no build for a page, whose main would load machine code, and its WebAssembly half.
  'node_modules/machine/index.js': "export const from = 'machine code'\n",
  'node_modules/machine-wasm32-wasi/index.js': "export const from = 'its half'\n",
  'entry.mjs': `
import { from } from 'machine'
import { version } from 'half-wasm32-wasi'
import { seesNode as core } from '@emnapi/core'
import { seesNode as threads } from '@emnapi/wasi-threads'
import { seesNode as other } from 'other'
import { seesNode as copy } from 'carries'
import { Made } from '@emnapi/runtime'
import { Buffer as Shim } from 'buffer'
console.log(JSON.stringify({ core, threads, other, copy, shimBuffer: Made === Shim, own: typeof process.versions.node, version, from }))
`
}

let dir = ''
let ran: unknown

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-napi-'))
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  for (const name of ['@emnapi/core', '@emnapi/wasi-threads', '@emnapi/runtime', 'other', 'carries', 'machine-wasm32-wasi', '@napi-rs/wasm-runtime', 'half-wasm32-wasi', 'half-wasm32-wasi/node_modules/@emnapi/runtime']) writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }))
  writeFileSync(join(dir, 'node_modules/machine/package.json'), JSON.stringify({ name: 'machine', type: 'module', main: 'index.js', napi: { binaryName: 'machine' } }))
  const out = join(dir, 'out.mjs')
  await esbuild.build({ entryPoints: [join(dir, 'entry.mjs')], absWorkingDir: dir, bundle: true, outfile: out, format: 'esm', platform: 'browser', logLevel: 'silent', plugins: [orivonShimPlugin()] })
  const child = spawnSync(process.execPath, [out], { encoding: 'utf8' })
  ran = child.status === 0 ? JSON.parse(child.stdout) : child.stderr
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('emnapi in a page', () => {
  it('sees no Node, in a package that carries it too, while the app and other packages do', () => {
    expect(ran).toMatchObject({ core: false, threads: false, copy: false, other: true, own: 'string' })
  })

  it('gives a WebAssembly half the runtime its loader runs on', () => {
    expect(ran).toMatchObject({ version: 'shared' })
  })

  it('takes the WebAssembly half of a package with no build for a page', () => {
    expect(ran).toMatchObject({ from: 'its half' })
  })

  it('makes its values from the shim\'s Buffer', () => {
    expect(ran).toMatchObject({ shimBuffer: true })
  })
})

describe('napiRuntimeSource', () => {
  it('leaves what asks for nothing, and a file of another package', () => {
    expect(napiRuntimeSource('export const a = 1 // emnapi', '/p/node_modules/@emnapi/core/dist/emnapi-core.js')).toBeUndefined()
    expect(napiRuntimeSource(SEES_NODE.replaceAll('emnapi', 'emscripten'), '/p/node_modules/other/index.js')).toBeUndefined()
    expect(napiRuntimeSource(SEES_NODE, '/p/src/index.js')).toBeUndefined()
  })

  it('gives a CommonJS runtime its Buffer with require', () => {
    expect(napiRuntimeSource("module.exports = typeof Buffer === 'function' // emnapi", '/p/node_modules/@emnapi/runtime/dist/emnapi.cjs.js')).toContain('require("buffer")')
  })

  it('leaves a package that is not napi-rs, or has no half installed', () => {
    expect(napiHalfFor('other', dir)).toBeUndefined()
    expect(napiHalfFor('half-wasm32-wasi', dir)).toBeUndefined()
    expect(napiHalfFor('machine/sub', dir)).toBeUndefined()
  })

  it('names the packages whose half is installed, and no other', () => {
    expect(napiParents(dir).sort()).toEqual(expect.arrayContaining(['half', 'machine']))
    expect(napiParents(dir)).not.toContain('other')
  })

  it('answers for a WebAssembly half alone', () => {
    expect(napiResolveFrom('@emnapi/runtime', join(dir, 'node_modules/other/index.js'))).toBeUndefined()
    expect(napiResolveFrom('events', join(dir, 'node_modules/half-wasm32-wasi/index.js'))).toBeUndefined()
  })

  it('answers emnapi\'s question on the same lines', () => {
    const out = napiRuntimeSource(SEES_NODE, 'C:\\p\\node_modules\\@emnapi\\core\\index.js')!
    expect(out.split('\n').length).toBe(SEES_NODE.split('\n').length)
    expect(out).toContain('const ENVIRONMENT_IS_NODE = false;')
  })
})
