// keys-wasm.generated.ts is the OpenSSL release linked by scripts/build-crypto-keys-engine.ts. A toolchain is not part
// of the test run, so this checks the module against what it records of itself, what it asks its host for, what it
// exports, that its random bytes are the host's, and that it names no folder of the machine that built it. After a
// change to the build script, rewrite the module with ORIVON_WRITE_CRYPTO_KEYS_ENGINE=1 (WASI_SDK_PATH set).

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { KEYS_EXPORTS, KEYS_GENERATED_MODULE, renderKeysModule, writeCryptoKeysEngine } from '../../../../scripts/build-crypto-keys-engine.js'
import { freshKeysEngine } from '../keys-engine.js'
import { KEYS_ENGINE_BYTES, KEYS_ENGINE_DEFLATED_BASE64, KEYS_ENGINE_SHA256 } from '../keys-wasm.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(KEYS_ENGINE_DEFLATED_BASE64, 'base64'))

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_CRYPTO_KEYS_ENGINE !== '1') return
  await writeCryptoKeysEngine()
}, 900_000)

it('holds the module its constants record', () => {
  expect(wasm.byteLength).toBe(KEYS_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(KEYS_ENGINE_SHA256)
  expect(readFileSync(KEYS_GENERATED_MODULE, 'utf8')).toBe(renderKeysModule(wasm))
})

it('exports every function the build names, asks its host for WASI calls only, and for no socket', () => {
  const module = new WebAssembly.Module(wasm)
  const exported = WebAssembly.Module.exports(module).map((entry) => entry.name)
  expect(KEYS_EXPORTS.filter((name) => !exported.includes(name))).toEqual([])
  const imports = WebAssembly.Module.imports(module)
  expect(imports.every((entry) => entry.module === 'wasi_snapshot_preview1' && !entry.name.startsWith('sock_'))).toBe(true)
})

it('is small enough for a page to compile at once, and names no folder of the machine that built it', () => {
  expect(wasm.byteLength).toBeLessThan(8 * 1024 * 1024)
  expect(wasm.toString('latin1')).not.toMatch(/\/home\/|\/Users\/|\/tmp\/orivon|wasi-sdk/)
})

it('draws its random bytes from the host, and two instances draw different ones', () => {
  const host = vi.spyOn(globalThis.crypto, 'getRandomValues')
  const draw = (): string => freshKeysEngine().with((scope) => {
    const out = scope.room(32)
    scope.ok('RAND_bytes', scope.x.RAND_bytes!(out, 32))
    return Buffer.from(scope.engine.copy(out, 32)).toString('hex')
  })
  const first = draw()
  expect(host).toHaveBeenCalled()
  expect(draw()).not.toBe(first)
  host.mockRestore()
})

it('wipes what a call borrowed', () => {
  const engine = freshKeysEngine()
  const at = engine.with((scope) => scope.bytes(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)))
  // The allocator writes its own links into the first words of a freed block; nothing of the data is left.
  expect([...engine.copy(at, 8)]).not.toEqual([1, 2, 3, 4, 5, 6, 7, 8])
})
