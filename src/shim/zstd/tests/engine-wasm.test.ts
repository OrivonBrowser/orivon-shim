// engine-wasm.generated.ts is the zstd release compiled by scripts/build-zstd-engine.ts. A toolchain is not part of the
// test run, so this checks the module against what it records of itself (its size and SHA-256), that it is the
// library's own functions and nothing else, and that the licence beside it is the one the module carries. After a
// change to the build script, rewrite the module with ORIVON_WRITE_ZSTD_ENGINE=1 (WASI_SDK_PATH set, and the release
// fetched or ZSTD_SOURCE_DIR naming an unpacked one) and read the diff.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { EXPORTED_FUNCTIONS, GENERATED_MODULE, LICENCE_FILE, renderGeneratedModule, writeZstdEngine, ZSTD_VERSION } from '../../../../scripts/build-zstd-engine.js'
import { loadZstdEngine } from '../engine.js'
import { ZSTD_ENGINE_BYTES, ZSTD_ENGINE_DEFLATED_BASE64, ZSTD_ENGINE_SHA256, ZSTD_ENGINE_VERSION } from '../engine-wasm.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(ZSTD_ENGINE_DEFLATED_BASE64, 'base64'))

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_ZSTD_ENGINE !== '1') return
  await writeZstdEngine()
}, 600_000)

it('holds the module its constants record', () => {
  expect(ZSTD_ENGINE_VERSION).toBe(ZSTD_VERSION)
  expect(wasm.byteLength).toBe(ZSTD_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(ZSTD_ENGINE_SHA256)
  expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(renderGeneratedModule({ wasm, licence: readFileSync(LICENCE_FILE, 'utf8') }))
})

it('exports the library functions the engine calls, its allocator and its start-up, and nothing else', () => {
  const module = new WebAssembly.Module(wasm)
  expect(WebAssembly.Module.exports(module).map((entry) => entry.name).sort()).toEqual([...EXPORTED_FUNCTIONS, '_initialize', 'memory'].sort())
})

it('imports only the clock and the exit the engine provides', () => {
  const module = new WebAssembly.Module(wasm)
  expect(WebAssembly.Module.imports(module).map((entry) => `${entry.module}.${entry.name}`).sort()).toEqual(['wasi_snapshot_preview1.clock_time_get'])
})

it('is zstd 1.5.7, the version Node 24.11.1 embeds, as the module itself answers', async () => {
  expect(ZSTD_VERSION).toBe('1.5.7')
  expect(ZSTD_ENGINE_VERSION).toBe(process.versions.zstd)
  expect((await loadZstdEngine()).version()).toBe(process.versions.zstd)
})

it('carries the BSD licence of the release it was built from, as a legal comment', () => {
  const licence = readFileSync(LICENCE_FILE, 'utf8')
  expect(licence).toContain('Copyright (c) Meta Platforms, Inc. and affiliates.')
  const source = readFileSync(fileURLToPath(new URL('../engine-wasm.generated.ts', import.meta.url)), 'utf8')
  expect(source.startsWith('/*!')).toBe(true)
  for (const line of licence.trim().split('\n')) expect(source).toContain(` * ${line}`.trimEnd())
})
