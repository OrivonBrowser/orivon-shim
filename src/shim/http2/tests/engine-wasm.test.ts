// engine-wasm.generated.ts is the nghttp2 release and glue.c compiled by scripts/build-nghttp2-engine.ts. A toolchain is not
// part of the test run, so this checks the module against what it records of itself and of glue.c, that it exports and
// imports exactly what the engine knows, and that the licence beside it is the one the module carries. After a change to
// glue.c or the build script, rewrite the module with ORIVON_WRITE_NGHTTP2_ENGINE=1 (WASI_SDK_PATH set, and the release
// fetched or NGHTTP2_SOURCE_DIR naming an unpacked one) and read the diff.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { GENERATED_MODULE, GLUE_SOURCE, LICENCE_FILE, NGHTTP2_VERSION, renderGeneratedModule, writeNghttp2Engine } from '../../../../scripts/build-nghttp2-engine.js'
import { loadHttp2Engine } from '../engine.js'
import { NGHTTP2_ENGINE_BYTES, NGHTTP2_ENGINE_DEFLATED_BASE64, NGHTTP2_ENGINE_SHA256, NGHTTP2_ENGINE_VERSION, NGHTTP2_GLUE_SHA256 } from '../engine-wasm.generated.js'

// test:changed reads src/shim/ scripts/

const wasm = inflateRawSync(Buffer.from(NGHTTP2_ENGINE_DEFLATED_BASE64, 'base64'))
const glue = readFileSync(GLUE_SOURCE, 'utf8')

it('is rebuilt from the release source when asked to', async () => {
  if (process.env.ORIVON_WRITE_NGHTTP2_ENGINE !== '1') return
  await writeNghttp2Engine()
}, 600_000)

it('holds the module its constants record, built from the glue beside it', () => {
  expect(NGHTTP2_ENGINE_VERSION).toBe(NGHTTP2_VERSION)
  expect(wasm.byteLength).toBe(NGHTTP2_ENGINE_BYTES)
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(NGHTTP2_ENGINE_SHA256)
  expect(createHash('sha256').update(glue).digest('hex')).toBe(NGHTTP2_GLUE_SHA256)
  expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(renderGeneratedModule({ wasm, licence: readFileSync(LICENCE_FILE, 'utf8') }))
})

it('exports what glue.c names, its memory and its start-up, and nothing else', () => {
  const named = [...glue.matchAll(/EXPORT\("(h2_[a-z_]+)"\)/g)].map((match) => match[1]!)
  expect(named.length).toBeGreaterThan(30)
  expect(WebAssembly.Module.exports(new WebAssembly.Module(wasm)).map((entry) => entry.name).sort()).toEqual([...named, '_initialize', 'memory'].sort())
})

it('imports the callbacks of the sessions, the clock, and the descriptor calls of the C library, and nothing else', () => {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm)).map((entry) => `${entry.module}.${entry.name}`).sort()
  const callbacks = [
    'data_read', 'on_altsvc', 'on_begin_headers', 'on_data_chunk', 'on_error', 'on_frame_not_send', 'on_frame_recv', 'on_frame_send',
    'on_goaway', 'on_header', 'on_invalid_frame', 'on_origin', 'on_ping', 'on_priority', 'on_settings', 'on_stream_close'
  ]
  expect(imports).toEqual([...callbacks.map((name) => `h2.${name}`), ...['clock_time_get', 'fd_close', 'fd_seek', 'fd_write'].map((name) => `wasi_snapshot_preview1.${name}`)])
})

it('is nghttp2 1.66.0, the version Node 24.11.1 embeds, as the module itself answers', async () => {
  expect(NGHTTP2_VERSION).toBe('1.66.0')
  expect(NGHTTP2_ENGINE_VERSION).toBe(process.versions.nghttp2)
  const engine = await loadHttp2Engine()
  expect(engine.text(engine.exports.h2_version())).toBe(process.versions.nghttp2)
})

it('carries the MIT licence of the release it was built from, as a legal comment', () => {
  const licence = readFileSync(LICENCE_FILE, 'utf8')
  expect(licence).toContain('Copyright (c) 2012, 2014, 2015, 2016 Tatsuhiro Tsujikawa')
  const source = readFileSync(fileURLToPath(new URL('../engine-wasm.generated.ts', import.meta.url)), 'utf8')
  expect(source.startsWith('/*!')).toBe(true)
  for (const line of licence.trim().split('\n')) expect(source).toContain(` * ${line}`.trimEnd())
})
