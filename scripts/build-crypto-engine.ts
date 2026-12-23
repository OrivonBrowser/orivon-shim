// Builds the cipher engine: the ciphers of OpenSSL's libcrypto, the release Node 24.11.1 embeds, compiled from its
// release source to WebAssembly with the small C file src/shim/crypto-engine/glue.c, and the TypeScript module
// src/shim/crypto-engine/engine-wasm.generated.ts that carries it.
//
//   node --experimental-strip-types scripts/build-crypto-engine.ts [--source <folder>]   write the module
//
// WASI_SDK_PATH names a wasi-sdk (https://github.com/WebAssembly/wasi-sdk). `--source` (or OPENSSL_SOURCE_DIR) names
// an unpacked release folder; left out, the release tarball is fetched into a temporary folder and its SHA-256
// checked first. OpenSSL configures with perl and builds with make. The unit test of
// src/shim/crypto-engine/tests/engine-wasm.test.ts runs this through ORIVON_WRITE_CRYPTO_ENGINE=1.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

export const OPENSSL_VERSION = '3.5.4'
const TARBALL_URL = `https://github.com/openssl/openssl/releases/download/openssl-${OPENSSL_VERSION}/openssl-${OPENSSL_VERSION}.tar.gz`
/** SHA-256 of that release tarball, as published beside it. */
const TARBALL_SHA256 = '967311f84955316969bdb1d8d4b983718ef42338639c621ec4c34fddef355e99'

export const GENERATED_MODULE = fileURLToPath(new URL('../src/shim/crypto-engine/engine-wasm.generated.ts', import.meta.url))
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/crypto-engine/LICENSE.openssl', import.meta.url))
export const GLUE_FILE = fileURLToPath(new URL('../src/shim/crypto-engine/glue.c', import.meta.url))

/**
 * What the library is configured without: no assembly, threads, sockets, loadable code, command line or QUIC, and
 * none of the public-key, certificate and digest families no cipher uses.
 */
export const CONFIGURE_OPTIONS = [
  'linux-generic32', 'no-asm', 'no-threads', 'no-shared', 'no-dso', 'no-sock', 'no-tests', 'no-ui-console', 'no-afalgeng',
  'no-engine', 'no-module', 'no-async', 'no-apps', 'no-docs', 'no-comp', 'no-secure-memory', 'no-quic', 'no-legacy',
  'no-autoload-config', 'no-posix-io', 'no-atexit', 'no-ec', 'no-dh', 'no-dsa', 'no-ml-dsa', 'no-ml-kem', 'no-slh-dsa',
  'no-cmp', 'no-cms', 'no-ct', 'no-ocsp', 'no-ts', 'no-srp', '--with-rand-seed=getrandom', '-O3',
  '-D_WASI_EMULATED_SIGNAL', '-D_WASI_EMULATED_PROCESS_CLOCKS', '-D_WASI_EMULATED_GETPID', '-DNO_SYSLOG'
] as const

/** Parallel compile jobs: a shared machine is not this build's to fill. */
export const JOBS = Math.min(4, availableParallelism())

export function run (command: string, args: readonly string[], cwd?: string, env?: Record<string, string>): void {
  const done = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28, cwd, env: { ...process.env, ...env } })
  if (done.status !== 0) throw new Error(`${command} failed (${String(done.status)}): ${done.stderr.slice(-4000)}${done.error?.message ?? ''}`)
}

/** An unpacked OpenSSL release: the folder given, or the release tarball fetched into `scratch` and checked. */
export async function sourceFolder (given: string | undefined, scratch: string): Promise<string> {
  if (given !== undefined) return given
  const response = await fetch(TARBALL_URL)
  if (!response.ok) throw new Error(`${TARBALL_URL}: ${String(response.status)}`)
  const tarball = Buffer.from(await response.arrayBuffer())
  const hash = createHash('sha256').update(tarball).digest('hex')
  if (hash !== TARBALL_SHA256) throw new Error(`${TARBALL_URL} hashes to ${hash}, not ${TARBALL_SHA256}`)
  writeFileSync(join(scratch, 'openssl.tar.gz'), tarball)
  run('tar', ['-xzf', join(scratch, 'openssl.tar.gz'), '-C', scratch])
  return join(scratch, `openssl-${OPENSSL_VERSION}`)
}

export interface BuiltEngine {
  /** The WebAssembly module. */
  wasm: Buffer
  /** The library's licence (Apache 2.0), as its release carries it. */
  licence: string
}

/** Compiles the library and the glue to WebAssembly with the wasi-sdk of WASI_SDK_PATH. */
export async function buildCryptoEngine (source?: string): Promise<BuiltEngine> {
  const sdk = process.env.WASI_SDK_PATH
  if (sdk === undefined || sdk === '') throw new Error('WASI_SDK_PATH names no wasi-sdk (set it to the folder of an unpacked wasi-sdk)')
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-crypto-'))
  try {
    const root = await sourceFolder(source ?? process.env.OPENSSL_SOURCE_DIR, scratch)
    const build = join(scratch, 'build')
    run('mkdir', ['-p', build])
    // The library records its compiler line and its source paths: the tools go by name and the source by a relative
    // path, so no folder of the machine that built it is in the module.
    run('cp', ['-r', root, join(scratch, 'openssl')])
    const tools = { CC: 'clang --target=wasm32-wasip1', AR: 'llvm-ar', RANLIB: 'llvm-ranlib', PATH: `${join(sdk, 'bin')}:${process.env.PATH ?? ''}` }
    run('perl', ['../openssl/Configure', ...CONFIGURE_OPTIONS], build, tools)
    run('make', [`-j${String(JOBS)}`, 'build_generated'], build, tools)
    run('make', [`-j${String(JOBS)}`, 'libcrypto.a'], build, tools)
    const out = join(scratch, 'crypto.wasm')
    run(join(sdk, 'bin', 'clang'), [
      `-ffile-prefix-map=${scratch}=.`, `-ffile-prefix-map=${fileURLToPath(new URL('..', import.meta.url))}=`,
      '--target=wasm32-wasip1', '-mexec-model=reactor', '-O3', '-DNDEBUG',
      '-D_WASI_EMULATED_SIGNAL', '-D_WASI_EMULATED_PROCESS_CLOCKS', '-D_WASI_EMULATED_GETPID', '-Wno-deprecated-declarations',
      `-I${join(root, 'include')}`, `-I${join(build, 'include')}`, `-I${root}`,
      `-I${join(root, 'providers', 'common', 'include')}`, `-I${join(root, 'providers', 'implementations', 'include')}`,
      `-I${join(build, 'providers', 'common', 'include')}`,
      '-ffunction-sections', GLUE_FILE, join(build, 'libcrypto.a'),
      '-lwasi-emulated-signal', '-lwasi-emulated-process-clocks', '-lwasi-emulated-getpid',
      '-Wl,--no-entry', '-Wl,-z,stack-size=1048576', '-Wl,--strip-all', '-Wl,--gc-sections',
      '-o', out
    ])
    const wasm = readFileSync(out)
    for (const folder of [scratch, sdk]) {
      if (wasm.includes(folder)) throw new Error(`the module names a folder of the machine that built it: ${folder}`)
    }
    return { wasm, licence: readFileSync(join(root, 'LICENSE.txt'), 'utf8') }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The text of src/shim/crypto-engine/engine-wasm.generated.ts for a build. */
export function renderGeneratedModule (built: BuiltEngine): string {
  const deflated = deflateRawSync(built.wasm, { level: 9 }).toString('base64')
  const lines: string[] = []
  for (let at = 0; at < deflated.length; at += 100) lines.push(`  '${deflated.slice(at, at + 100)}'`)
  return `/*!
 * OpenSSL ${OPENSSL_VERSION}, compiled to WebAssembly in this module.
 * Copyright (c) 1998-2025 The OpenSSL Project Authors
 * Apache License 2.0, whose text is beside this module in LICENSE.openssl.
 */

// Generated by scripts/build-crypto-engine.ts from the OpenSSL ${OPENSSL_VERSION} release source and ./glue.c. Do not
// hand-edit: rewrite it with
// ORIVON_WRITE_CRYPTO_ENGINE=1 npx vitest run src/shim/crypto-engine/tests/engine-wasm.test.ts (WASI_SDK_PATH set)

/** The OpenSSL release the module was built from. */
export const CRYPTO_ENGINE_VERSION = '${OPENSSL_VERSION}'

/** The module's size in bytes, before it is deflated. */
export const CRYPTO_ENGINE_BYTES = ${String(built.wasm.byteLength)}

/** SHA-256 of the module, before it is deflated. */
export const CRYPTO_ENGINE_SHA256 = '${createHash('sha256').update(built.wasm).digest('hex')}'

/** SHA-256 of the glue.c it was built with. */
export const CRYPTO_ENGINE_GLUE_SHA256 = '${createHash('sha256').update(readFileSync(GLUE_FILE, 'utf8')).digest('hex')}'

/** The module, raw-deflated and base64 encoded. */
export const CRYPTO_ENGINE_DEFLATED_BASE64 = [
${lines.join(',\n')}
].join('')
`
}

/** Builds the engine and writes the generated module and the licence beside it. */
export async function writeCryptoEngine (source?: string): Promise<void> {
  const built = await buildCryptoEngine(source)
  writeFileSync(GENERATED_MODULE, renderGeneratedModule(built))
  writeFileSync(LICENCE_FILE, built.licence)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--source')
  await writeCryptoEngine(flag === -1 ? undefined : process.argv[flag + 1])
}
