// Builds the llhttp engine: the HTTP parser Node embeds, compiled from its release's C sources to WebAssembly with the
// one table of scripts/llhttp-glue.c, and the TypeScript module src/shim/llhttp/engine-wasm.generated.ts that carries it.
//
//   node --experimental-strip-types scripts/build-llhttp-engine.ts [--source <folder>]   write the module
//
// WASI_SDK_PATH names a wasi-sdk (https://github.com/WebAssembly/wasi-sdk). `--source` (or LLHTTP_SOURCE_DIR) names an
// unpacked llhttp release folder; left out, the release tarball is fetched into a temporary folder and its SHA-256
// checked first. The unit test of src/shim/llhttp/tests/engine-wasm.test.ts runs this through ORIVON_WRITE_LLHTTP_ENGINE=1.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

export const LLHTTP_VERSION = '9.3.0'
const TARBALL_URL = `https://github.com/nodejs/llhttp/archive/refs/tags/release/v${LLHTTP_VERSION}.tar.gz`
/** SHA-256 of that release tarball. */
const TARBALL_SHA256 = '1a2b45cb8dda7082b307d336607023aa65549d6f060da1d246b1313da22b685a'

export const GENERATED_MODULE = fileURLToPath(new URL('../src/shim/llhttp/engine-wasm.generated.ts', import.meta.url))
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/llhttp/LICENSE-llhttp.txt', import.meta.url))
const GLUE = fileURLToPath(new URL('./llhttp-glue.c', import.meta.url))

/** The functions the engine calls. Nothing else is exported. */
export const EXPORTED_FUNCTIONS = [
  'orivon_parser_new', 'orivon_parser_init', 'malloc', 'free',
  'llhttp_execute', 'llhttp_finish', 'llhttp_pause', 'llhttp_resume', 'llhttp_resume_after_upgrade',
  'llhttp_should_keep_alive', 'llhttp_get_method', 'llhttp_get_status_code', 'llhttp_get_http_major',
  'llhttp_get_http_minor', 'llhttp_get_upgrade', 'llhttp_get_errno', 'llhttp_get_error_pos',
  'llhttp_get_error_reason', 'llhttp_errno_name',
  'llhttp_set_lenient_headers', 'llhttp_set_lenient_chunked_length', 'llhttp_set_lenient_keep_alive',
  'llhttp_set_lenient_transfer_encoding', 'llhttp_set_lenient_version', 'llhttp_set_lenient_data_after_close',
  'llhttp_set_lenient_optional_lf_after_cr', 'llhttp_set_lenient_optional_crlf_after_chunk',
  'llhttp_set_lenient_optional_cr_before_lf', 'llhttp_set_lenient_spaces_after_chunk_size'
] as const

function run (command: string, args: readonly string[]): void {
  const done = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
  if (done.status !== 0) throw new Error(`${command} failed (${String(done.status)}): ${done.stderr}${done.error?.message ?? ''}`)
}

/** An unpacked llhttp release: the folder given, or the release tarball fetched into `scratch` and checked. */
async function sourceFolder (given: string | undefined, scratch: string): Promise<string> {
  if (given !== undefined) return given
  const response = await fetch(TARBALL_URL)
  if (!response.ok) throw new Error(`${TARBALL_URL}: ${String(response.status)}`)
  const tarball = Buffer.from(await response.arrayBuffer())
  const hash = createHash('sha256').update(tarball).digest('hex')
  if (hash !== TARBALL_SHA256) throw new Error(`${TARBALL_URL} hashes to ${hash}, not ${TARBALL_SHA256}`)
  writeFileSync(join(scratch, 'llhttp.tar.gz'), tarball)
  run('tar', ['-xzf', join(scratch, 'llhttp.tar.gz'), '-C', scratch])
  return join(scratch, `llhttp-release-v${LLHTTP_VERSION}`)
}

export interface BuiltEngine {
  /** The WebAssembly module. */
  wasm: Buffer
  /** The library's MIT licence text, as its release carries it. */
  licence: string
}

/** Compiles the parser to WebAssembly with the wasi-sdk of WASI_SDK_PATH. */
export async function buildLlhttpEngine (source?: string): Promise<BuiltEngine> {
  const sdk = process.env.WASI_SDK_PATH
  if (sdk === undefined || sdk === '') throw new Error('WASI_SDK_PATH names no wasi-sdk (set it to the folder of an unpacked wasi-sdk)')
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-llhttp-'))
  try {
    const root = await sourceFolder(source ?? process.env.LLHTTP_SOURCE_DIR, scratch)
    const out = join(scratch, 'llhttp.wasm')
    run(join(sdk, 'bin', 'clang'), [
      '--target=wasm32-wasip1', '-mexec-model=reactor', '-O2', '-DNDEBUG',
      // api.c's own WebAssembly block declares a shorter callback table; the glue has Node's.
      '-U__wasm__',
      `-I${join(root, 'include')}`,
      join(root, 'src', 'llhttp.c'), join(root, 'src', 'api.c'), join(root, 'src', 'http.c'), GLUE,
      '-Wl,--no-entry', '-Wl,--strip-all',
      ...EXPORTED_FUNCTIONS.map((name) => `-Wl,--export=${name}`),
      '-o', out
    ])
    return { wasm: readFileSync(out), licence: readFileSync(join(root, 'LICENSE'), 'utf8') }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The text of the generated module: the licence as a legal comment, then the module raw-deflated and in base64. */
export function renderGeneratedModule (built: BuiltEngine): string {
  const deflated = deflateRawSync(built.wasm, { level: 9 }).toString('base64')
  const lines: string[] = []
  for (let at = 0; at < deflated.length; at += 100) lines.push(`  '${deflated.slice(at, at + 100)}'`)
  const notice = built.licence.trim().split('\n').map((line) => ` * ${line}`.trimEnd()).join('\n')
  return `/*!
 * llhttp ${LLHTTP_VERSION}, compiled to WebAssembly in this module. Its licence (MIT):
 *
${notice}
 */

// Generated by scripts/build-llhttp-engine.ts from the llhttp ${LLHTTP_VERSION} release source and scripts/llhttp-glue.c. Do not
// hand-edit: rewrite it with ORIVON_WRITE_LLHTTP_ENGINE=1 npx vitest run src/shim/llhttp/tests/engine-wasm.test.ts
// (WASI_SDK_PATH set)

/** The llhttp release the module was built from. */
export const LLHTTP_ENGINE_VERSION = '${LLHTTP_VERSION}'

/** The module's size in bytes, before it is deflated. */
export const LLHTTP_ENGINE_BYTES = ${String(built.wasm.byteLength)}

/** SHA-256 of the module, before it is deflated. */
export const LLHTTP_ENGINE_SHA256 = '${createHash('sha256').update(built.wasm).digest('hex')}'

/** The module, raw-deflated and base64 encoded. */
export const LLHTTP_ENGINE_DEFLATED_BASE64 = [
${lines.join(',\n')}
].join('')
`
}

/** Builds the engine and writes the generated module and the licence beside it. */
export async function writeLlhttpEngine (source?: string): Promise<void> {
  const built = await buildLlhttpEngine(source)
  writeFileSync(GENERATED_MODULE, renderGeneratedModule(built))
  writeFileSync(LICENCE_FILE, built.licence)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--source')
  await writeLlhttpEngine(flag === -1 ? undefined : process.argv[flag + 1])
}
