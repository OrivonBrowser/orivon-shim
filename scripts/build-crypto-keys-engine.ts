// Builds the key engine: OpenSSL's libcrypto, the release Node 24.11.1 embeds, linked to a WebAssembly module that
// exports the public functions src/shim/crypto-engine/keys-engine.ts calls, and the TypeScript module
// src/shim/crypto-engine/keys-wasm.generated.ts that carries it. No source but OpenSSL's own is compiled: the module
// is the library, and everything that calls it is TypeScript.
//
//   node --experimental-strip-types scripts/build-crypto-keys-engine.ts [--source <folder>]   write the module
//
// WASI_SDK_PATH and `--source` are those of scripts/build-crypto-engine.ts. The unit test of
// src/shim/crypto-engine/tests/keys-wasm.test.ts runs this through ORIVON_WRITE_CRYPTO_KEYS_ENGINE=1.
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { JOBS, OPENSSL_VERSION, run, sourceFolder } from './build-crypto-engine.ts'

export const KEYS_GENERATED_MODULE = fileURLToPath(new URL('../src/shim/crypto-engine/keys-wasm.generated.ts', import.meta.url))

/** The default provider as OpenSSL builds it, without what a page has no use for: code loading, sockets, files, tools. */
export const KEYS_CONFIGURE_OPTIONS = [
  'linux-generic32', 'no-asm', 'no-threads', 'no-shared', 'no-dso', 'no-sock', 'no-tests', 'no-ui-console', 'no-afalgeng',
  'no-engine', 'no-module', 'no-async', 'no-apps', 'no-docs', 'no-comp', 'no-secure-memory', 'no-quic', 'no-legacy',
  'no-autoload-config', 'no-posix-io', 'no-atexit', 'no-cmp', 'no-cms', 'no-ct', 'no-ocsp', 'no-ts', 'no-srp',
  '--with-rand-seed=getrandom', '-O3',
  '-D_WASI_EMULATED_SIGNAL', '-D_WASI_EMULATED_PROCESS_CLOCKS', '-D_WASI_EMULATED_GETPID', '-DNO_SYSLOG'
] as const

/** The library's functions the module exports, and the C library's allocator. */
export const KEYS_EXPORTS = [
  'malloc', 'free', 'OPENSSL_cleanse', 'CRYPTO_free', 'CRYPTO_malloc',
  'ERR_get_error', 'ERR_lib_error_string', 'ERR_reason_error_string', 'ERR_clear_error', 'RAND_bytes',
  'EVP_MAC_fetch', 'EVP_MAC_free', 'EVP_MAC_CTX_new', 'EVP_MAC_CTX_free', 'EVP_MAC_init', 'EVP_MAC_update', 'EVP_MAC_final',
  'EVP_KDF_fetch', 'EVP_KDF_free', 'EVP_KDF_CTX_new', 'EVP_KDF_CTX_free', 'EVP_KDF_derive', 'EVP_PBE_scrypt_ex',
  'd2i_AutoPrivateKey', 'd2i_PUBKEY', 'i2d_PUBKEY', 'EVP_PKEY2PKCS8', 'i2d_PKCS8_PRIV_KEY_INFO', 'PKCS8_PRIV_KEY_INFO_free',
  'EVP_PKEY_free', 'EVP_PKEY_CTX_new_from_pkey', 'EVP_PKEY_CTX_new_from_name', 'EVP_PKEY_CTX_free', 'EVP_PKEY_CTX_set_params',
  'EVP_PKEY_keygen_init', 'EVP_PKEY_generate', 'EVP_PKEY_CTX_set_rsa_padding', 'EVP_PKEY_CTX_set_rsa_oaep_md_name',
  'EVP_PKEY_CTX_set0_rsa_oaep_label', 'EVP_PKEY_encrypt_init', 'EVP_PKEY_encrypt', 'EVP_PKEY_decrypt_init', 'EVP_PKEY_decrypt',
  'EVP_PKEY_sign_init', 'EVP_PKEY_sign', 'EVP_PKEY_verify_init', 'EVP_PKEY_verify', 'EVP_PKEY_verify_recover_init', 'EVP_PKEY_verify_recover',
  'EVP_PKEY_derive_init', 'EVP_PKEY_derive_set_peer', 'EVP_PKEY_derive',
  'EVP_MD_CTX_new', 'EVP_MD_CTX_free', 'EVP_DigestSignInit_ex', 'EVP_DigestSign', 'EVP_DigestVerifyInit_ex', 'EVP_DigestVerify',
  'BN_new', 'BN_clear_free', 'BN_bin2bn', 'BN_bn2binpad', 'BN_CTX_new', 'BN_CTX_free', 'BN_set_flags',
  'BN_mod_exp_mont_consttime'
] as const

/** Compiles the library with the wasi-sdk of WASI_SDK_PATH and links it to one module. */
export async function buildCryptoKeysEngine (source?: string): Promise<Buffer> {
  const sdk = process.env.WASI_SDK_PATH
  if (sdk === undefined || sdk === '') throw new Error('WASI_SDK_PATH names no wasi-sdk (set it to the folder of an unpacked wasi-sdk)')
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-crypto-keys-'))
  try {
    const root = await sourceFolder(source ?? process.env.OPENSSL_SOURCE_DIR, scratch)
    const build = join(scratch, 'build')
    mkdirSync(build, { recursive: true })
    // The library records its compiler line and its source paths: the tools go by name and the source by a relative
    // path, so no folder of the machine that built it is in the module.
    cpSync(root, join(scratch, 'openssl'), { recursive: true })
    const tools = { CC: 'clang --target=wasm32-wasip1', AR: 'llvm-ar', RANLIB: 'llvm-ranlib', PATH: `${join(sdk, 'bin')}:${process.env.PATH ?? ''}` }
    run('perl', ['../openssl/Configure', ...KEYS_CONFIGURE_OPTIONS], build, tools)
    run('make', [`-j${String(JOBS)}`, 'build_generated'], build, tools)
    run('make', [`-j${String(JOBS)}`, 'libcrypto.a'], build, tools)
    const out = join(scratch, 'keys.wasm')
    run(join(sdk, 'bin', 'clang'), [
      '--target=wasm32-wasip1', '-mexec-model=reactor',
      ...KEYS_EXPORTS.flatMap((name) => [`-Wl,-u,${name}`, `-Wl,--export=${name}`]),
      join(build, 'libcrypto.a'), '-lwasi-emulated-signal', '-lwasi-emulated-process-clocks', '-lwasi-emulated-getpid',
      '-Wl,-z,stack-size=1048576', '-Wl,--strip-all', '-Wl,--gc-sections', '-o', out
    ])
    const wasm = readFileSync(out)
    for (const folder of [scratch, sdk]) {
      if (wasm.includes(folder)) throw new Error(`the module names a folder of the machine that built it: ${folder}`)
    }
    return wasm
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The text of src/shim/crypto-engine/keys-wasm.generated.ts for a build. */
export function renderKeysModule (wasm: Buffer): string {
  const deflated = deflateRawSync(wasm, { level: 9 }).toString('base64')
  const lines: string[] = []
  for (let at = 0; at < deflated.length; at += 100) lines.push(`  '${deflated.slice(at, at + 100)}'`)
  return `/*!
 * OpenSSL ${OPENSSL_VERSION}, compiled to WebAssembly in this module.
 * Copyright (c) 1998-2025 The OpenSSL Project Authors
 * Apache License 2.0, whose text is beside this module in LICENSE.openssl.
 */

// Generated by scripts/build-crypto-keys-engine.ts from the OpenSSL ${OPENSSL_VERSION} release source. Do not hand-edit:
// rewrite it with
// ORIVON_WRITE_CRYPTO_KEYS_ENGINE=1 npx vitest run src/shim/crypto-engine/tests/keys-wasm.test.ts (WASI_SDK_PATH set)

/** The OpenSSL release the module was built from. */
export const KEYS_ENGINE_VERSION = '${OPENSSL_VERSION}'

/** The module's size in bytes, before it is deflated. */
export const KEYS_ENGINE_BYTES = ${String(wasm.byteLength)}

/** SHA-256 of the module, before it is deflated. */
export const KEYS_ENGINE_SHA256 = '${createHash('sha256').update(wasm).digest('hex')}'

/** The module, raw-deflated and base64 encoded. */
export const KEYS_ENGINE_DEFLATED_BASE64 = [
${lines.join(',\n')}
].join('')
`
}

export async function writeCryptoKeysEngine (source?: string): Promise<void> {
  writeFileSync(KEYS_GENERATED_MODULE, renderKeysModule(await buildCryptoKeysEngine(source)))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--source')
  await writeCryptoKeysEngine(flag === -1 ? undefined : process.argv[flag + 1])
}
