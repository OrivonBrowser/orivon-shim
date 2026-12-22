// engine-wasm.generated.ts is the OpenSSL release and ../glue.c compiled by scripts/build-openssl-engine.ts. A
// toolchain is not part of the test run, so this checks the module against what it records of itself, that the glue
// is the one it was built with, that it asks its host only for what ../engine.ts provides, and that it names no
// folder of the machine that built it. After a change to the glue or the build script, rewrite the module with
// ORIVON_WRITE_OPENSSL_ENGINE=1 (WASI_SDK_PATH set; OPENSSL_SOURCE_DIR names an unpacked release, or it is fetched).

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { GENERATED_MODULE, GLUE_FILE, LICENCE_FILE, OPENSSL_VERSION, renderGeneratedModule, writeOpensslEngine } from '../../../../scripts/build-openssl-engine.js'
import { loadTlsEngine } from '../engine.js'
import {
  OPENSSL_ENGINE_BYTES, OPENSSL_ENGINE_DEFLATED_BASE64, OPENSSL_ENGINE_GLUE_SHA256, OPENSSL_ENGINE_SHA256, OPENSSL_ENGINE_VERSION
} from '../engine-wasm.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(OPENSSL_ENGINE_DEFLATED_BASE64, 'base64'))

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_OPENSSL_ENGINE !== '1') return
  await writeOpensslEngine()
}, 900_000)

it('holds the module its constants record', () => {
  expect(OPENSSL_ENGINE_VERSION).toBe(OPENSSL_VERSION)
  expect(wasm.byteLength).toBe(OPENSSL_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(OPENSSL_ENGINE_SHA256)
  expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(renderGeneratedModule({ wasm, licence: readFileSync(LICENCE_FILE, 'utf8') }))
})

it('was built with the glue that is here', () => {
  expect(createHash('sha256').update(readFileSync(GLUE_FILE, 'utf8')).digest('hex')).toBe(OPENSSL_ENGINE_GLUE_SHA256)
})

it('imports the three callbacks of the glue and the WASI calls the engine provides, and no socket', () => {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm))
  expect(imports.filter((entry) => entry.module === 'orivon').map((entry) => entry.name).sort()).toEqual(['alpn_select', 'psk_client', 'psk_server'])
  expect(imports.filter((entry) => entry.module !== 'orivon').every((entry) => entry.module === 'wasi_snapshot_preview1' && !entry.name.startsWith('sock_'))).toBe(true)
})

it('names no folder of the machine that built it', () => {
  expect(wasm.toString('latin1')).not.toMatch(/\/home\/|\/Users\/|\/tmp\/orivon|wasi-sdk/)
})

it('is the OpenSSL release Node 24.11.1 embeds, as the module itself answers', async () => {
  expect(process.versions.openssl).toBe(OPENSSL_VERSION)
  expect((await loadTlsEngine()).version()).toContain(`OpenSSL ${OPENSSL_VERSION}`)
})

it('carries the licence of the release', () => {
  expect(readFileSync(LICENCE_FILE, 'utf8')).toContain('Apache License')
})
