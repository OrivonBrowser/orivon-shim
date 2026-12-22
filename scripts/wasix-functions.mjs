#!/usr/bin/env node
// Writes src/shim/wasi/wasix-functions.json: every function a WASIX program can import, by the module it imports it
// from, read from the definitions at the commits given. The support table of WASIX (src/shim/wasi/support.json) must
// have a row for each, which src/shim/wasi/tests/support.test.ts holds it to. Needs the network.
//
//   node scripts/wasix-functions.mjs <commit of WebAssembly/WASI> <commit of wasix-org/wasix-witx>
//   node scripts/wasix-functions.mjs --check    exit 1 when the file is not what its own commits give
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const FILE = fileURLToPath(new URL('../src/shim/wasi/wasix-functions.json', import.meta.url))

/** The definition files, by the import module each defines. */
const DEFINITIONS = {
  wasi_snapshot_preview1: { repository: 'WebAssembly/WASI', path: 'preview1/witx/wasi_snapshot_preview1.witx' },
  wasix_32v1: { repository: 'wasix-org/wasix-witx', path: 'phases/snapshot/witx/wasix_v1.witx' }
}
/** The one import of the wasi-threads proposal, which WASIX's C library starts a thread with. */
const THREADS = { wasi: ['thread-spawn'] }

/** @param {string} repository @param {string} path @param {string} commit */
async function functionsOf (repository, path, commit) {
  const response = await fetch(`https://raw.githubusercontent.com/${repository}/${commit}/${path}`)
  if (!response.ok) throw new Error(`${repository} ${path} at ${commit}: HTTP ${response.status}`)
  const names = [...(await response.text()).matchAll(/@interface func \(export "([^"]+)"/g)].map((match) => String(match[1]))
  if (names.length === 0) throw new Error(`${repository} ${path} at ${commit} defines no function`)
  return [...new Set(names)].sort()
}

/** @param {string} wasi @param {string} wasix */
async function fileText (wasi, wasix) {
  const { wasi_snapshot_preview1: preview1, wasix_32v1: extension } = DEFINITIONS
  return `${JSON.stringify({
    sources: { [preview1.repository]: wasi, [extension.repository]: wasix },
    functions: {
      wasi_snapshot_preview1: await functionsOf(preview1.repository, preview1.path, wasi),
      wasix_32v1: await functionsOf(extension.repository, extension.path, wasix),
      ...THREADS
    }
  }, null, 2)}\n`
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--check') {
  const current = readFileSync(FILE, 'utf8')
  const { sources } = JSON.parse(current)
  const fresh = await fileText(sources[DEFINITIONS.wasi_snapshot_preview1.repository], sources[DEFINITIONS.wasix_32v1.repository])
  if (fresh !== current) {
    console.error('wasix-functions: src/shim/wasi/wasix-functions.json is not what the commits it names give')
    process.exitCode = 1
  }
} else if (args.length === 2) {
  writeFileSync(FILE, await fileText(String(args[0]), String(args[1])))
} else {
  console.error('Usage: node scripts/wasix-functions.mjs <commit of WebAssembly/WASI> <commit of wasix-org/wasix-witx> | --check')
  process.exitCode = 2
}
