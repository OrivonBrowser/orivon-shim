// Builds the zlib engine: the zlib Node 24.11.1 is built with, which is Chromium's fork of it (deps/zlib of Node's
// release, `process.versions.zlib` 1.3.1-470d3a2), compiled to WebAssembly, and the TypeScript module
// src/shim/zlib/engine.generated.ts that carries it. No C of ours is compiled: clang takes the library's own sources
// and the linker exports the library's own functions, so the compressed bytes are the ones Node writes. The x86 and Arm
// paths of the fork are left out (CPU_NO_SIMD): they change its speed, not its output.
//
//   node --experimental-strip-types scripts/build-zlib-engine.ts [--source <folder>]   write the module
//
// WASI_SDK_PATH names a wasi-sdk (https://github.com/WebAssembly/wasi-sdk); the script reads nothing else about the
// machine. `--source` (or ZLIB_SOURCE_DIR) names a deps/zlib folder of that Node release; left out, the release tarball
// is fetched into a temporary folder and its SHA-256 checked first. The unit test of
// src/shim/zlib/tests/engine-wasm.test.ts runs this through ORIVON_WRITE_ZLIB_ENGINE=1.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

export const NODE_VERSION = '24.11.1'
export const ZLIB_VERSION = '1.3.1-470d3a2'
const TARBALL_URL = `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}.tar.xz`
/** SHA-256 of that release tarball, as the release's SHASUMS256.txt records it. */
const TARBALL_SHA256 = 'ea4da35f1c9ca376ec6837e1e30cee30d491847fe152a3f0378dc1156d954bbd'

export const GENERATED_MODULE = fileURLToPath(new URL('../src/shim/zlib/engine.generated.ts', import.meta.url))
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/zlib/LICENSE.zlib', import.meta.url))

/** The library's functions the codec calls, and the allocator it calls them with. Nothing else is exported. */
export const EXPORTED_FUNCTIONS = [
  'zlibVersion',
  'deflateInit2_', 'deflate', 'deflateEnd', 'deflateReset', 'deflateParams', 'deflateSetDictionary',
  'inflateInit2_', 'inflate', 'inflateEnd', 'inflateReset', 'inflateSetDictionary',
  'malloc', 'free'
] as const

/** The streaming compressor and decompressor and what they stand on: no gzip file functions, no one-call forms. */
const SOURCES = ['adler32.c', 'crc32.c', 'deflate.c', 'inffast.c', 'inflate.c', 'inftrees.c', 'trees.c', 'zutil.c']

/**
 * The licence of the fork's own files compiled here (contrib/optimizations/insert_string.h among them): their headers
 * name "the BSD-style license ... in the Chromium source repository", which the Node release does not carry.
 */
const CHROMIUM_LICENCE = `Copyright 2015 The Chromium Authors

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
`

function run (command: string, args: readonly string[]): void {
  const done = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
  if (done.status !== 0) throw new Error(`${command} failed (${String(done.status)}): ${done.stderr}${done.error?.message ?? ''}`)
}

/** The fork's folder: the one given, or deps/zlib of the release tarball, fetched into `scratch` and checked. */
async function sourceFolder (given: string | undefined, scratch: string): Promise<string> {
  if (given !== undefined) return given
  const response = await fetch(TARBALL_URL)
  if (!response.ok) throw new Error(`${TARBALL_URL}: ${String(response.status)}`)
  const tarball = Buffer.from(await response.arrayBuffer())
  const hash = createHash('sha256').update(tarball).digest('hex')
  if (hash !== TARBALL_SHA256) throw new Error(`${TARBALL_URL} hashes to ${hash}, not ${TARBALL_SHA256}`)
  writeFileSync(join(scratch, 'node.tar.xz'), tarball)
  run('tar', ['-xJf', join(scratch, 'node.tar.xz'), '-C', scratch, `node-v${NODE_VERSION}/deps/zlib`])
  return join(scratch, `node-v${NODE_VERSION}`, 'deps', 'zlib')
}

export interface BuiltEngine {
  /** The WebAssembly module. */
  wasm: Buffer
  /** zlib's licence as the release carries it, then the fork's. */
  licence: string
}

/** Compiles the fork to WebAssembly with the wasi-sdk of WASI_SDK_PATH. */
export async function buildZlibEngine (source?: string): Promise<BuiltEngine> {
  const sdk = process.env.WASI_SDK_PATH
  if (sdk === undefined || sdk === '') throw new Error('WASI_SDK_PATH names no wasi-sdk (set it to the folder of an unpacked wasi-sdk)')
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-zlib-'))
  try {
    const root = await sourceFolder(source ?? process.env.ZLIB_SOURCE_DIR, scratch)
    const out = join(scratch, 'zlib.wasm')
    run(join(sdk, 'bin', 'clang'), [
      '--target=wasm32-wasip1', '-mexec-model=reactor', '-O2', '-DNDEBUG', '-DCPU_NO_SIMD', '-fno-ident',
      `-ffile-prefix-map=${root}=/zlib`, `-I${root}`,
      ...SOURCES.map((file) => join(root, file)),
      '-Wl,--no-entry', '-Wl,--strip-all',
      ...EXPORTED_FUNCTIONS.map((name) => `-Wl,--export=${name}`),
      '-o', out
    ])
    return { wasm: readFileSync(out), licence: `${readFileSync(join(root, 'LICENSE'), 'utf8').trim()}\n\n${CHROMIUM_LICENCE}` }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The text of src/shim/zlib/engine.generated.ts for a build: the licence as a legal comment, then the module raw-deflated and in base64. */
export function renderGeneratedModule (built: BuiltEngine): string {
  const deflated = deflateRawSync(built.wasm, { level: 9 }).toString('base64')
  const lines: string[] = []
  for (let at = 0; at < deflated.length; at += 100) lines.push(`  '${deflated.slice(at, at + 100)}'`)
  const notice = built.licence.trim().split('\n').map((line) => ` * ${line}`.trimEnd()).join('\n')
  return `/*!
 * zlib ${ZLIB_VERSION} (Chromium's fork, as Node ${NODE_VERSION} carries it), compiled to WebAssembly in this module. Its licence:
 *
${notice}
 */

// Generated by scripts/build-zlib-engine.ts from deps/zlib of the Node ${NODE_VERSION} release: the library's own functions,
// compiled with wasi-sdk and exported by the linker, with no C of this package's. Do not hand-edit: rewrite it with
// ORIVON_WRITE_ZLIB_ENGINE=1 npx vitest run src/shim/zlib/tests/engine-wasm.test.ts (WASI_SDK_PATH set)

/** The zlib release the module was built from. */
export const ZLIB_ENGINE_VERSION = '${ZLIB_VERSION}'

/** The module's size in bytes, before it is deflated. */
export const ZLIB_ENGINE_BYTES = ${String(built.wasm.byteLength)}

/** SHA-256 of the module, before it is deflated. */
export const ZLIB_ENGINE_SHA256 = '${createHash('sha256').update(built.wasm).digest('hex')}'

/** The module, raw-deflated and base64 encoded. */
export const ZLIB_ENGINE_DEFLATED_BASE64 = [
${lines.join(',\n')}
].join('')
`
}

/** Builds the engine and writes the generated module and the licence beside it. */
export async function writeZlibEngine (source?: string): Promise<void> {
  const built = await buildZlibEngine(source)
  writeFileSync(GENERATED_MODULE, renderGeneratedModule(built))
  writeFileSync(LICENCE_FILE, built.licence)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--source')
  await writeZlibEngine(flag === -1 ? undefined : process.argv[flag + 1])
}
