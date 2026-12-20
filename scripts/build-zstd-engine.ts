// Builds the zstd engine: Meta's reference zstd library, compiled from its release source to WebAssembly, and the
// TypeScript module src/shim/zstd/engine-wasm.generated.ts that carries it. No C of ours is compiled: clang takes the
// library's own sources and the linker exports the library's own functions, so the engine is the code Node 24.11.1
// embeds and every parameter, flush operation and error is the library's.
//
//   node --experimental-strip-types scripts/build-zstd-engine.ts [--source <folder>]   write the module
//
// WASI_SDK_PATH names a wasi-sdk (https://github.com/WebAssembly/wasi-sdk); the script reads nothing else about the
// machine. `--source` (or ZSTD_SOURCE_DIR) names an unpacked zstd release folder; left out, the release tarball is
// fetched into a temporary folder and its SHA-256 checked first. The unit test of src/shim/zstd/tests/engine-wasm.test.ts
// runs this through ORIVON_WRITE_ZSTD_ENGINE=1.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

export const ZSTD_VERSION = '1.5.7'
const TARBALL_URL = `https://github.com/facebook/zstd/releases/download/v${ZSTD_VERSION}/zstd-${ZSTD_VERSION}.tar.gz`
/** SHA-256 of that release tarball, as published beside it. */
const TARBALL_SHA256 = 'eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3'

export const GENERATED_MODULE = fileURLToPath(new URL('../src/shim/zstd/engine-wasm.generated.ts', import.meta.url))
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/zstd/LICENSE.zstd', import.meta.url))

/** The library's functions the engine calls, and the allocator it calls them with. Nothing else is exported. */
export const EXPORTED_FUNCTIONS = [
  'ZSTD_versionString',
  'ZSTD_isError', 'ZSTD_getErrorCode', 'ZSTD_getErrorName',
  'ZSTD_createCCtx', 'ZSTD_freeCCtx', 'ZSTD_CCtx_setParameter', 'ZSTD_CCtx_setPledgedSrcSize', 'ZSTD_CCtx_reset',
  'ZSTD_CCtx_loadDictionary', 'ZSTD_cParam_getBounds', 'ZSTD_compressStream2',
  'ZSTD_createDCtx', 'ZSTD_freeDCtx', 'ZSTD_DCtx_setParameter', 'ZSTD_DCtx_reset', 'ZSTD_DCtx_loadDictionary',
  'ZSTD_dParam_getBounds', 'ZSTD_decompressStream',
  'malloc', 'free'
] as const

/** The library without its dictionary builder, its legacy decoders, its multithreaded compressor's thread pool and its x86 assembly. */
const SOURCES = [
  'common/debug.c', 'common/entropy_common.c', 'common/error_private.c', 'common/fse_decompress.c', 'common/pool.c',
  'common/threading.c', 'common/xxhash.c', 'common/zstd_common.c',
  'compress/fse_compress.c', 'compress/hist.c', 'compress/huf_compress.c', 'compress/zstd_compress.c',
  'compress/zstd_compress_literals.c', 'compress/zstd_compress_sequences.c', 'compress/zstd_compress_superblock.c',
  'compress/zstd_double_fast.c', 'compress/zstd_fast.c', 'compress/zstd_lazy.c', 'compress/zstd_ldm.c',
  'compress/zstd_opt.c', 'compress/zstd_preSplit.c', 'compress/zstdmt_compress.c',
  'decompress/huf_decompress.c', 'decompress/zstd_ddict.c', 'decompress/zstd_decompress.c',
  'decompress/zstd_decompress_block.c'
]

function run (command: string, args: readonly string[]): void {
  const done = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
  if (done.status !== 0) throw new Error(`${command} failed (${String(done.status)}): ${done.stderr}${done.error?.message ?? ''}`)
}

/** An unpacked zstd release: the folder given, or the release tarball fetched into `scratch` and checked. */
async function sourceFolder (given: string | undefined, scratch: string): Promise<string> {
  if (given !== undefined) return given
  const response = await fetch(TARBALL_URL)
  if (!response.ok) throw new Error(`${TARBALL_URL}: ${String(response.status)}`)
  const tarball = Buffer.from(await response.arrayBuffer())
  const hash = createHash('sha256').update(tarball).digest('hex')
  if (hash !== TARBALL_SHA256) throw new Error(`${TARBALL_URL} hashes to ${hash}, not ${TARBALL_SHA256}`)
  writeFileSync(join(scratch, 'zstd.tar.gz'), tarball)
  run('tar', ['-xzf', join(scratch, 'zstd.tar.gz'), '-C', scratch])
  return join(scratch, `zstd-${ZSTD_VERSION}`)
}

export interface BuiltEngine {
  /** The WebAssembly module. */
  wasm: Buffer
  /** The library's BSD licence text, as its release carries it. */
  licence: string
}

/** Compiles the library to WebAssembly with the wasi-sdk of WASI_SDK_PATH. */
export async function buildZstdEngine (source?: string): Promise<BuiltEngine> {
  const sdk = process.env.WASI_SDK_PATH
  if (sdk === undefined || sdk === '') throw new Error('WASI_SDK_PATH names no wasi-sdk (set it to the folder of an unpacked wasi-sdk)')
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-zstd-'))
  try {
    const root = await sourceFolder(source ?? process.env.ZSTD_SOURCE_DIR, scratch)
    const lib = join(root, 'lib')
    const out = join(scratch, 'zstd.wasm')
    run(join(sdk, 'bin', 'clang'), [
      '--target=wasm32-wasip1', '-mexec-model=reactor', '-O2', '-DNDEBUG',
      // No x86 assembly, no legacy frame formats, no worker threads (the library's own single-threaded build).
      '-DZSTD_DISABLE_ASM=1', '-DZSTD_LEGACY_SUPPORT=0', '-DZSTD_MULTITHREAD=0',
      `-I${lib}`, `-I${join(lib, 'common')}`, `-I${join(lib, 'compress')}`, `-I${join(lib, 'decompress')}`,
      ...SOURCES.map((file) => join(lib, file)),
      '-Wl,--no-entry', '-Wl,-z,stack-size=1048576', '-Wl,--strip-all',
      ...EXPORTED_FUNCTIONS.map((name) => `-Wl,--export=${name}`),
      '-o', out
    ])
    return { wasm: readFileSync(out), licence: readFileSync(join(root, 'LICENSE'), 'utf8') }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The text of src/shim/zstd/engine-wasm.generated.ts for a build: the licence as a legal comment, then the module raw-deflated and in base64. */
export function renderGeneratedModule (built: BuiltEngine): string {
  const deflated = deflateRawSync(built.wasm, { level: 9 }).toString('base64')
  const lines: string[] = []
  for (let at = 0; at < deflated.length; at += 100) lines.push(`  '${deflated.slice(at, at + 100)}'`)
  const notice = built.licence.trim().split('\n').map((line) => ` * ${line}`.trimEnd()).join('\n')
  return `/*!
 * Zstandard ${ZSTD_VERSION}, compiled to WebAssembly in this module. Its licence (the BSD licence the library offers beside the GPLv2):
 *
${notice}
 */

// Generated by scripts/build-zstd-engine.ts from the zstd ${ZSTD_VERSION} release source: the library's own functions, compiled
// with wasi-sdk and exported by the linker, with no C of this package's. Do not hand-edit: rewrite it with
// ORIVON_WRITE_ZSTD_ENGINE=1 npx vitest run src/shim/zstd/tests/engine-wasm.test.ts (WASI_SDK_PATH set)

/** The zstd release the module was built from. */
export const ZSTD_ENGINE_VERSION = '${ZSTD_VERSION}'

/** The module's size in bytes, before it is deflated. */
export const ZSTD_ENGINE_BYTES = ${String(built.wasm.byteLength)}

/** SHA-256 of the module, before it is deflated. */
export const ZSTD_ENGINE_SHA256 = '${createHash('sha256').update(built.wasm).digest('hex')}'

/** The module, raw-deflated and base64 encoded. */
export const ZSTD_ENGINE_DEFLATED_BASE64 = [
${lines.join(',\n')}
].join('')
`
}

/** Builds the engine and writes the generated module and the licence beside it. */
export async function writeZstdEngine (source?: string): Promise<void> {
  const built = await buildZstdEngine(source)
  writeFileSync(GENERATED_MODULE, renderGeneratedModule(built))
  writeFileSync(LICENCE_FILE, built.licence)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--source')
  await writeZstdEngine(flag === -1 ? undefined : process.argv[flag + 1])
}
