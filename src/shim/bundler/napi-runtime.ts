// What emnapi, the Node-API a napi-rs package's WebAssembly half is loaded by, is given in a page's bundle. Like the
// plugin, this file is erasable TypeScript that imports only `node:` modules.
//
// - emnapi takes a realm for Node when `process.versions.node` is a string, and then speaks to its threads with `once` and
//   `unref`, which a page's Worker has not. The shim gives a page Node's `process`, so emnapi's question is answered no:
//   these are the files a package publishes for a page. `process` stays for everything else in them.
// - The runtime makes a Buffer for what a call returns from `globalThis.Buffer`, which a bundle has only where its own
//   code asks for one. It is given the shim's.
//
// - A package's WebAssembly half makes its context from `@emnapi/runtime` and instantiates with `@napi-rs/wasm-runtime`,
//   whose `@emnapi/core` is the one npm put beside it. Where the half asks for a version of its own, npm nests that one
//   below it and the two do not fit: the call panics. Both are taken from where `@napi-rs/wasm-runtime` takes them.
//
// - A napi-rs package with no build for a page (`@napi-rs/pinyin`) loads its machine code first, which no bundle holds.
//   Where its `-wasm32-wasi` package is installed, a page takes that, as it takes the one a `browser` field names.
//
// A package may carry a copy of emnapi in a file of its own (`@rolldown/browser`), so the first two go by what a file
// holds and not by its package's name. A file that holds neither, and asks for none of these, is left as it is.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterPrologue } from './source-pass.ts'

const RUNTIME = /[\\/]node_modules[\\/]@emnapi[\\/]runtime[\\/]/
/** emnapi's question of the realm, as its builds write it, in `const`, `var` or `let`. */
const NODE_QUESTION = /\b(const|var|let) ENVIRONMENT_IS_NODE = typeof process\b[^;]*;/g
const OF_EMNAPI = /emnapi/
/** What only the runtime's code holds, so a copy of it is known by. */
const COPY_OF_RUNTIME = /\bemnapi_create_memory_view\b/
const ASKS_BUFFER = /\btypeof Buffer\b/
const ES_MODULE = /^\s*(?:export\b|import\s*['"{*]|import\s+[\w$])/m

const SCRIPT = /\.[cm]?js$/
const OF_A_PACKAGE = /[\\/]node_modules[\\/]/

/** Whether `file` is one `napiRuntimeSource` may change, for a bundler's filter. */
export function napiRuntimeFile (file: string): boolean {
  return SCRIPT.test(file) && OF_A_PACKAGE.test(file)
}

/** `source` of `file` as a page's bundle takes it, or undefined where it is left as it is. */
export function napiRuntimeSource (source: string, file: string): string | undefined {
  if (!napiRuntimeFile(file) || !OF_EMNAPI.test(source)) return undefined
  // The answer keeps the declaration's lines, so no line of the file moves.
  let changed = source.replace(NODE_QUESTION, (whole: string, kind: string) => `${kind} ENVIRONMENT_IS_NODE = false;${'\n'.repeat(whole.split('\n').length - 1)}`)
  if (ASKS_BUFFER.test(changed) && (RUNTIME.test(file) || COPY_OF_RUNTIME.test(changed))) {
    changed = afterPrologue(changed, ES_MODULE.test(changed) ? 'import { Buffer } from "buffer";' : 'var Buffer = require("buffer").Buffer;')
  }
  return changed === source ? undefined : changed
}

/** The requests `napiResolveFrom` may answer, for a bundler's filter. */
export const NAPI_SHARED = /^@emnapi\/(?:core|runtime)(?:\/|$)/
/** Whether `file` lies in the folder of an installed package that is a WebAssembly half, by its name. */
function inHalf (file: string): boolean {
  const [holder, scope, name] = file.split(/[\\/]/).slice(-4)
  return name !== undefined && name.includes('-wasm32-wasi') && (scope === 'node_modules' || (scope?.startsWith('@') === true && holder === 'node_modules'))
}

/**
 * The folder to resolve `request` from in place of `importer`'s: that of the `@napi-rs/wasm-runtime` a package's
 * WebAssembly half runs on, where `importer` is a file of such a half and one is installed. Undefined otherwise.
 */
export function napiResolveFrom (request: string, importer: string): string | undefined {
  if (!NAPI_SHARED.test(request) || !inHalf(importer)) return undefined
  for (let folder = dirname(importer); ; folder = dirname(folder)) {
    const found = join(folder, 'node_modules', '@napi-rs', 'wasm-runtime')
    if (existsSync(join(found, 'package.json'))) return realpathSync(found)
    if (dirname(folder) === folder) return undefined
  }
}

/** A bare package name: no path, no subpath, no `node:`. */
export const NAPI_PACKAGE_NAME = /^(?:@[^\/.][^\/]*\/)?[^\/.@:][^\/:]*$/

function installedFrom (name: string, from: string): string | undefined {
  for (let folder = from; ; folder = dirname(folder)) {
    const found = join(folder, 'node_modules', name)
    if (existsSync(join(found, 'package.json'))) return realpathSync(found)
    if (dirname(folder) === folder) return undefined
  }
}

const halves = new Map<string, { readonly name: string, readonly from: string } | null>()

/**
 * What a page takes for `request`, written in a file of `folder`: the installed `-wasm32-wasi` package of a napi-rs
 * package that names no build for a page, and the folder to resolve it from. Undefined for any other request.
 */
export function napiHalfFor (request: string, folder: string): { readonly name: string, readonly from: string } | undefined {
  if (!NAPI_PACKAGE_NAME.test(request)) return undefined
  const key = `${folder}\0${request}`
  let found = halves.get(key)
  if (found === undefined) {
    found = null
    const dir = installedFrom(request, folder)
    if (dir !== undefined) {
      const { napi, browser, exports } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { napi?: { packageName?: string }, browser?: unknown, exports?: unknown }
      if (typeof napi === 'object' && napi !== null && browser === undefined && exports === undefined) {
        const name = `${napi.packageName ?? request}-wasm32-wasi`
        if (installedFrom(name, dir) !== undefined) found = { name, from: dir }
      }
    }
    halves.set(key, found)
  }
  return found ?? undefined
}

const HALF_NAME = /-wasm32-wasi$/

/**
 * The package names whose `-wasm32-wasi` package is installed where `folder` or a folder above it finds packages: what a
 * bundler asks `napiHalfFor` about, so that every other name costs it nothing.
 */
export function napiParents (folder: string): string[] {
  const found = new Set<string>()
  const listed = (dir: string): string[] => {
    try { return readdirSync(dir) } catch { return [] }
  }
  for (let from = folder; ; from = dirname(from)) {
    const modules = join(from, 'node_modules')
    for (const entry of listed(modules)) {
      for (const name of entry.startsWith('@') ? listed(join(modules, entry)).map((one) => `${entry}/${one}`) : [entry]) {
        if (HALF_NAME.test(name)) found.add(name.replace(HALF_NAME, ''))
      }
    }
    if (dirname(from) === from) return [...found]
  }
}
