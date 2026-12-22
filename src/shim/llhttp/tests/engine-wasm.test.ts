// engine-wasm.generated.ts is the llhttp release compiled by scripts/build-llhttp-engine.ts. A toolchain is not part of
// the test run, so this checks the module against what it records of itself, that it exports only what the engine calls,
// and that the licence beside it is the one the module carries. After a change to the build script or the glue, rewrite
// it with ORIVON_WRITE_LLHTTP_ENGINE=1 (WASI_SDK_PATH set, and the release fetched or LLHTTP_SOURCE_DIR naming an
// unpacked one) and read the diff.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { EXPORTED_FUNCTIONS, GENERATED_MODULE, LICENCE_FILE, LLHTTP_VERSION, renderGeneratedModule, writeLlhttpEngine } from '../../../../scripts/build-llhttp-engine.js'
import { LLHTTP_ENGINE_BYTES, LLHTTP_ENGINE_DEFLATED_BASE64, LLHTTP_ENGINE_SHA256, LLHTTP_ENGINE_VERSION } from '../engine-wasm.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(LLHTTP_ENGINE_DEFLATED_BASE64, 'base64'))

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_LLHTTP_ENGINE !== '1') return
  await writeLlhttpEngine()
}, 600_000)

it('holds the module its constants record', () => {
  expect(LLHTTP_ENGINE_VERSION).toBe(LLHTTP_VERSION)
  expect(wasm.byteLength).toBe(LLHTTP_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(LLHTTP_ENGINE_SHA256)
  expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(renderGeneratedModule({ wasm, licence: readFileSync(LICENCE_FILE, 'utf8') }))
})

it('exports the functions the engine calls, its start-up and its memory, and nothing else', () => {
  const module = new WebAssembly.Module(wasm)
  expect(WebAssembly.Module.exports(module).map((entry) => entry.name).sort()).toEqual([...EXPORTED_FUNCTIONS, '_initialize', 'memory'].sort())
})

it('imports only the parser callbacks and the exit', () => {
  const module = new WebAssembly.Module(wasm)
  const imports = WebAssembly.Module.imports(module).map((entry) => entry.module === 'env' ? entry.name : `${entry.module}.${entry.name}`)
  expect(imports.filter((name) => !name.startsWith('on_'))).toEqual(imports.includes('wasi_snapshot_preview1.proc_exit') ? ['wasi_snapshot_preview1.proc_exit'] : [])
  expect(imports.filter((name) => name.startsWith('on_'))).toHaveLength(11)
})

it('is the llhttp Node 24.11.1 embeds', () => {
  expect(LLHTTP_ENGINE_VERSION).toBe(process.versions.llhttp)
})

it('carries the MIT licence of the release it was built from, as a legal comment', () => {
  const licence = readFileSync(LICENCE_FILE, 'utf8')
  expect(licence).toContain('Fedor Indutny')
  const source = readFileSync(GENERATED_MODULE, 'utf8')
  expect(source.startsWith('/*!')).toBe(true)
  for (const line of licence.trim().split('\n')) expect(source).toContain(` * ${line}`.trimEnd())
})
