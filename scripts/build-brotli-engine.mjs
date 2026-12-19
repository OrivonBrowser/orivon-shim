/**
 * Builds Google's reference Brotli library (the C sources of v1.1.0, the version Node 24 embeds) to a WebAssembly
 * module with wasi-sdk, and writes `src/shim/brotli/engine.generated.ts`: the module deflated and base64-encoded,
 * with the digests that say what it was built from.
 *
 * No machine path is named here: the compiler comes from `WASI_SDK_PATH` and the sources from `BROTLI_SRC`, a
 * checkout (or an unpacked archive) of Brotli v1.1.0. Run `node scripts/build-brotli-engine.mjs`, or run the freshness
 * test with `ORIVON_WRITE_BROTLI_ENGINE=1`; both need the two variables. CI has neither, so there the test holds the
 * checked-in module to its recorded digests.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRaw } from 'pako'
import { isInvokedDirectly } from './cli.mjs'

export const GENERATED_FILE = fileURLToPath(new URL('../src/shim/brotli/engine.generated.ts', import.meta.url))
/** The library's licence, which the generated file carries as a legal comment so every bundle that holds the module holds it too. */
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/brotli/LICENSE-brotli.txt', import.meta.url))

/** The release the module is built from, and the digest of the compiled sources of it (checked before anything is compiled). */
export const BROTLI_VERSION = '1.1.0'
export const BROTLI_COMMIT = 'ed738e842d2fbdf2d6459e39267a633c4a9b2f5d'
export const BROTLI_SOURCE_DIGEST = '6e2130a6718919a562e7773e6e5b152772b97524f72a4f1ffa423ede53702d04'

/** What the module exports for the shim, besides its memory. The encoder, the decoder, and the allocator they call. */
export const EXPORTS = [
  'malloc', 'free',
  'BrotliEncoderVersion', 'BrotliEncoderCreateInstance', 'BrotliEncoderSetParameter', 'BrotliEncoderCompressStream',
  'BrotliEncoderDestroyInstance',
  'BrotliDecoderVersion', 'BrotliDecoderCreateInstance', 'BrotliDecoderSetParameter', 'BrotliDecoderDecompressStream',
  'BrotliDecoderGetErrorCode', 'BrotliDecoderErrorString', 'BrotliDecoderDestroyInstance'
]

/** The imports the module may have: wasi-libc's `proc_exit`, which `abort` reaches, and nothing else. */
export const ALLOWED_IMPORTS = ['wasi_snapshot_preview1.proc_exit']

/** The compiled source folders of the library; `c/tools` (the command line) and `c/fuzz` are left out. */
const SOURCE_FOLDERS = ['c/common', 'c/dec', 'c/enc', 'c/include']

function listFiles (folder) {
  return readdirSync(folder, { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory() ? listFiles(join(folder, entry.name)) : [join(folder, entry.name)])
    .sort()
}

/** The SHA-256 over every compiled source file's path and bytes, in path order: the same for any checkout of the release. */
export function sourceDigest (brotliSrc) {
  const hash = createHash('sha256')
  for (const folder of SOURCE_FOLDERS) {
    for (const file of listFiles(join(brotliSrc, folder))) {
      if (!/\.(c|h)$/.test(file)) continue
      hash.update(relative(brotliSrc, file).split(sep).join('/')).update('\0').update(readFileSync(file)).update('\0')
    }
  }
  return hash.digest('hex')
}

function compilerVersion (clang) {
  return execFileSync(clang, ['--version'], { encoding: 'utf8' }).split('\n')[0].trim()
}

/** Compiles the library. Returns the WebAssembly bytes and the recorded description of how they were made. */
export function buildBrotliEngine ({ wasiSdk, brotliSrc }) {
  if (!wasiSdk) throw new Error('WASI_SDK_PATH is not set: it names the wasi-sdk folder that holds bin/clang')
  if (!brotliSrc) throw new Error(`BROTLI_SRC is not set: it names a checkout of Brotli v${BROTLI_VERSION} (commit ${BROTLI_COMMIT})`)
  const versionHeader = readFileSync(join(brotliSrc, 'c/common/version.h'), 'utf8')
  const major = /#define BROTLI_VERSION_MAJOR (\d+)/.exec(versionHeader)?.[1]
  const minor = /#define BROTLI_VERSION_MINOR (\d+)/.exec(versionHeader)?.[1]
  const patch = /#define BROTLI_VERSION_PATCH (\d+)/.exec(versionHeader)?.[1]
  if (`${major}.${minor}.${patch}` !== BROTLI_VERSION) throw new Error(`BROTLI_SRC holds Brotli ${major}.${minor}.${patch}, not ${BROTLI_VERSION}`)
  const digest = sourceDigest(brotliSrc)
  if (digest !== BROTLI_SOURCE_DIGEST) {
    throw new Error(`BROTLI_SRC's compiled sources digest is ${digest}, not ${BROTLI_SOURCE_DIGEST}: it is not the release this module is pinned to`)
  }

  const clang = join(wasiSdk, 'bin', 'clang')
  const sysroot = join(wasiSdk, 'share', 'wasi-sysroot')
  const sources = ['c/common', 'c/dec', 'c/enc'].flatMap((folder) => listFiles(join(brotliSrc, folder))).filter((file) => file.endsWith('.c'))
  const work = mkdtempSync(join(tmpdir(), 'brotli-engine-'))
  try {
    const out = join(work, 'brotli.wasm')
    execFileSync(clang, [
      '--target=wasm32-wasip1', `--sysroot=${sysroot}`, '-mexec-model=reactor',
      '-O2', '-g0', '-DNDEBUG', '-fno-ident', `-ffile-prefix-map=${brotliSrc}=/brotli`,
      `-I${join(brotliSrc, 'c/include')}`,
      ...sources,
      '-Wl,--gc-sections', '-Wl,--strip-all', '-Wl,--no-entry',
      ...EXPORTS.map((name) => `-Wl,--export=${name}`),
      '-o', out
    ], { stdio: ['ignore', 'inherit', 'inherit'] })
    const wasm = readFileSync(out)
    return {
      wasm,
      description: {
        version: BROTLI_VERSION,
        sourceCommit: BROTLI_COMMIT,
        sourceDigest: digest,
        compiler: compilerVersion(clang),
        wasmSha256: createHash('sha256').update(wasm).digest('hex'),
        wasmBytes: wasm.length
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** Throws when the module imports anything but what the shim supplies, or lacks an export it calls. */
export async function assertModuleSurface (wasm) {
  const module = await WebAssembly.compile(wasm)
  const imports = WebAssembly.Module.imports(module).map((entry) => `${entry.module}.${entry.name}`)
  const unexpected = imports.filter((name) => !ALLOWED_IMPORTS.includes(name))
  if (unexpected.length > 0) throw new Error(`the module imports ${unexpected.join(', ')}, which the shim does not supply`)
  const exported = new Set(WebAssembly.Module.exports(module).map((entry) => entry.name))
  const missing = [...EXPORTS, 'memory'].filter((name) => !exported.has(name))
  if (missing.length > 0) throw new Error(`the module does not export ${missing.join(', ')}`)
}

const CHUNK = 6000

/** The TypeScript the shim imports: the description, and the module raw-deflated and base64-encoded in lines of a fixed width. */
export function generatedSource (wasm, description) {
  const deflated = Buffer.from(deflateRaw(wasm, { level: 9 })).toString('base64')
  const lines = []
  for (let at = 0; at < deflated.length; at += CHUNK) lines.push(`  '${deflated.slice(at, at + CHUNK)}'`)
  const notice = readFileSync(LICENCE_FILE, 'utf8').trim().split('\n').map((line) => ` * ${line}`.trimEnd()).join('\n')
  return `/*!
 * Google's reference Brotli library, v${description.version}, compiled to WebAssembly in this module. Its licence (MIT):
 *
${notice}
 */

// GENERATED by scripts/build-brotli-engine.mjs: do not edit by hand. Rewrite it with ORIVON_WRITE_BROTLI_ENGINE=1 (see README.md).
//
// Google's reference Brotli library, v${description.version}, compiled to WebAssembly with wasi-sdk (${description.compiler}).
// It is the library Node 24 embeds, so the shim's Brotli streams produce the bytes Node's do. The licence of the
// library is in LICENSE-brotli.txt, beside this file, and the comment above carries it into every bundle.

/** What the embedded module is, and what it was built from. */
export const BROTLI_ENGINE = {
  version: '${description.version}',
  sourceCommit: '${description.sourceCommit}',
  sourceDigest: '${description.sourceDigest}',
  compiler: '${description.compiler}',
  wasmSha256: '${description.wasmSha256}',
  wasmBytes: ${description.wasmBytes}
} as const

/** The module's bytes, raw-deflated and base64-encoded. */
export const BROTLI_ENGINE_DEFLATED_BASE64: string = [
${lines.join(',\n')}
].join('')
`
}

export async function main () {
  const { wasm, description } = buildBrotliEngine({ wasiSdk: process.env.WASI_SDK_PATH, brotliSrc: process.env.BROTLI_SRC })
  await assertModuleSurface(wasm)
  mkdirSync(dirname(GENERATED_FILE), { recursive: true })
  writeFileSync(GENERATED_FILE, generatedSource(wasm, description))
  console.log(`wrote ${relative(process.cwd(), GENERATED_FILE)}: ${description.wasmBytes} bytes of WebAssembly, sha256 ${description.wasmSha256}`)
  if (statSync(GENERATED_FILE).size === 0) throw new Error('the generated file is empty')
}

if (isInvokedDirectly(import.meta.url)) {
  await main()
}
