// engine.generated.ts is Node's zlib compiled by scripts/build-zlib-engine.ts. A toolchain is not part of the test run,
// so this checks the module against what it records of itself (its size and SHA-256), that it is the library's own
// functions and nothing else, and that the licence beside it is the one the module carries. After a change to the build
// script, rewrite the module with ORIVON_WRITE_ZLIB_ENGINE=1 (WASI_SDK_PATH set, and the release fetched or
// ZLIB_SOURCE_DIR naming its deps/zlib) and read the diff.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { EXPORTED_FUNCTIONS, GENERATED_MODULE, LICENCE_FILE, renderGeneratedModule, writeZlibEngine, ZLIB_VERSION } from '../../../../scripts/build-zlib-engine.js'
import { zlibEngineNow } from '../engine.js'
import { ZLIB_ENGINE_BYTES, ZLIB_ENGINE_DEFLATED_BASE64, ZLIB_ENGINE_SHA256, ZLIB_ENGINE_VERSION } from '../engine.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(ZLIB_ENGINE_DEFLATED_BASE64, 'base64'))

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_ZLIB_ENGINE !== '1') return
  await writeZlibEngine()
}, 600_000)

it('holds the module its constants record', () => {
  expect(wasm.byteLength).toBe(ZLIB_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(ZLIB_ENGINE_SHA256)
  expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(renderGeneratedModule({ wasm, licence: readFileSync(LICENCE_FILE, 'utf8') }))
})

it('exports the library functions the codec calls, its allocator and its start-up, and imports nothing', () => {
  const module = new WebAssembly.Module(wasm)
  expect(WebAssembly.Module.exports(module).map((entry) => entry.name).sort()).toEqual([...EXPORTED_FUNCTIONS, '_initialize', 'memory'].sort())
  expect(WebAssembly.Module.imports(module)).toEqual([])
})

it('is the zlib Node 24.11.1 is built with', () => {
  expect(ZLIB_VERSION).toBe(process.versions.zlib)
  expect(ZLIB_ENGINE_VERSION).toBe(process.versions.zlib)
  const exports = zlibEngineNow()!
  const bytes = new Uint8Array(exports.memory.buffer)
  const at = exports.zlibVersion()
  expect(String.fromCharCode(...bytes.subarray(at, bytes.indexOf(0, at)))).toBe('1.3.1')
})
