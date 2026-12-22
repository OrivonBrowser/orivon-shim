// engine-wasm.generated.ts is the OpenSSL release and ../glue.c compiled by scripts/build-crypto-engine.ts. A
// toolchain is not part of the test run, so this checks the module against what it records of itself, that the glue is
// the one it was built with, that it asks its host only for WASI calls, and that it names no folder of the machine that
// built it. After a change to the glue or the build script, rewrite the module with ORIVON_WRITE_CRYPTO_ENGINE=1
// (WASI_SDK_PATH set; OPENSSL_SOURCE_DIR names an unpacked release, or it is fetched).

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { GENERATED_MODULE, GLUE_FILE, LICENCE_FILE, OPENSSL_VERSION, renderGeneratedModule, writeCryptoEngine } from '../../../../scripts/build-crypto-engine.js'
import { cryptoEngine } from '../engine.js'
import {
  CRYPTO_ENGINE_BYTES, CRYPTO_ENGINE_DEFLATED_BASE64, CRYPTO_ENGINE_GLUE_SHA256, CRYPTO_ENGINE_SHA256, CRYPTO_ENGINE_VERSION
} from '../engine-wasm.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(CRYPTO_ENGINE_DEFLATED_BASE64, 'base64'))

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_CRYPTO_ENGINE !== '1') return
  await writeCryptoEngine()
}, 900_000)

it('holds the module its constants record', () => {
  expect(CRYPTO_ENGINE_VERSION).toBe(OPENSSL_VERSION)
  expect(wasm.byteLength).toBe(CRYPTO_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(CRYPTO_ENGINE_SHA256)
  expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(renderGeneratedModule({ wasm, licence: readFileSync(LICENCE_FILE, 'utf8') }))
})

it('was built with the glue that is here', () => {
  expect(createHash('sha256').update(readFileSync(GLUE_FILE, 'utf8')).digest('hex')).toBe(CRYPTO_ENGINE_GLUE_SHA256)
})

it('asks its host for WASI calls only, and for no socket', () => {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm))
  expect(imports.every((entry) => entry.module === 'wasi_snapshot_preview1' && !entry.name.startsWith('sock_'))).toBe(true)
})

it('is small enough for a page to compile at once, and names no folder of the machine that built it', () => {
  expect(wasm.byteLength).toBeLessThan(8 * 1024 * 1024)
  expect(wasm.toString('latin1')).not.toMatch(/\/home\/|\/Users\/|\/tmp\/orivon|wasi-sdk/)
})

it('is the OpenSSL release Node 24.11.1 embeds, and instantiates', () => {
  expect(process.versions.openssl).toBe(OPENSSL_VERSION)
  expect(cryptoEngine().exports.memory.buffer.byteLength).toBeGreaterThan(0)
})

it('carries the licence of the release', () => {
  expect(readFileSync(LICENCE_FILE, 'utf8')).toContain('Apache License')
})
