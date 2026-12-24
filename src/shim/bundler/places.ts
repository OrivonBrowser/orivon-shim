// The name a bundle gives a file, which holds no folder of the computer that built it beyond the file's own project.
// Inside the app's folder it is the path from that folder. Outside, a package's file is named from the first
// `node_modules` above it, and any other file from its own project (the nearest folder above it with a `package.json`
// that has a name, else its own), told apart by a hash of the way there from the app's folder. README.md says what each
// name is. esbuild writes a module's path from the build's working folder in comments and wrapper keys, so a build whose
// files lie elsewhere has those rewritten in its outputs.
//
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildResult, PluginBuild } from 'esbuild'

const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

const posixed = (path: string): string => path.replace(/\\/g, '/')

/** True where `path`, a `relative()` answer, leaves the folder it was taken from. */
const leaves = (path: string): boolean => path === '..' || path.startsWith('../') || isAbsolute(path)

/** The folder `appRoot` names, or the build's working folder, by its real path: esbuild names a file by its own. */
export function rootOf (build: PluginBuild, appRoot: string | undefined): string {
  const given = resolve(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd())
  try { return realpathSync(given) } catch { return given }
}

function ancestors (folder: string): string[] {
  const up = dirname(folder)
  return up === folder ? [folder] : [folder, ...ancestors(up)]
}

/** True where a lookup from the app's folder finds another file under `name` before it could find `file`. */
function shadowed (root: string, name: string, file: string): boolean {
  const found = ancestors(root).map((folder) => join(folder, name)).find((candidate) => existsSync(candidate))
  return found !== undefined && realpathSync(found) !== file
}

function named (folder: string): boolean {
  try { return typeof JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name === 'string' } catch { return false }
}

/** `file` as named from its own project, behind a hash of the way there from the app's folder. */
function outside (root: string, file: string): string {
  const base = ancestors(dirname(file)).find(named) ?? dirname(file)
  const id = createHash('sha256').update(posixed(relative(root, base))).digest('hex').slice(0, 8)
  return `outside/${id}/${posixed(relative(base, file))}`
}

/** The path of `file` below the virtual root, with forward slashes. */
export function placeName (root: string, file: string): string {
  const inside = posixed(relative(root, file))
  if (!leaves(inside)) return inside
  const parts = file.split(/[\\/]/)
  const modules = parts.indexOf('node_modules')
  if (modules !== -1) {
    const name = parts.slice(modules).join('/')
    return shadowed(root, name, file) ? outside(root, file) : name
  }
  // This package where it is linked in, not installed: the same name an installed copy has.
  const own = posixed(relative(PACKAGE_ROOT, file))
  return leaves(own) ? outside(root, file) : `node_modules/@orivon/shim/${own}`
}

/** A string literal as esbuild prints one, read back. */
function literal (text: string): string | undefined {
  try { return JSON.parse(text.replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1')) } catch { return undefined }
}

/** `text` with each module name of `names` replaced where esbuild writes one: the comment above a module, and its wrapper's key. */
function renamed (text: string, names: ReadonlyMap<string, string>): string {
  return text
    .replace(/^([ \t]*(?:\/\/|\/\*) )(.+?)((?: \*\/)?)$/gm, (line, open: string, name: string, close: string) => names.has(name) ? `${open}${names.get(name)!}${close}` : line)
    .replace(/^([ \t]*)("(?:[^"\\\n]|\\.)*")(?=\([\w, ]*\) \{$)/gm, (line, indent: string, key: string) => {
      const name = names.get(literal(key) ?? '')
      return name === undefined ? line : `${indent}${JSON.stringify(name)}`
    })
}

/** Rewrites, in a build's outputs, each name esbuild gave a file from its working folder that is not the file's place. */
export function renameModules (build: PluginBuild, appRoot: string | undefined): void {
  // esbuild writes a module's name only in a bundle.
  if (build.initialOptions.bundle !== true) return
  build.initialOptions.metafile = true
  build.onEnd((result: BuildResult) => {
    if (result.metafile === undefined) return
    const working = build.initialOptions.absWorkingDir ?? process.cwd()
    let from = working
    try { from = realpathSync(working) } catch {}
    const root = rootOf(build, appRoot)
    const names = new Map<string, string>()
    for (const input of Object.keys(result.metafile.inputs)) {
      // A module of a namespace is `namespace:path`; a drive letter is one letter.
      if (/^[\w-]{2,}:/.test(input)) continue
      const name = placeName(root, resolve(from, input.replace(/\?.*$/, ''))) + (/\?.*$/.exec(input)?.[0] ?? '')
      if (name !== input) names.set(input, name)
    }
    if (names.size === 0) return
    if (result.outputFiles !== undefined) {
      for (const output of result.outputFiles) {
        if (!/\.(?:[cm]?js|css)$/.test(output.path)) continue
        const text = output.text
        const next = renamed(text, names)
        if (next !== text) Object.defineProperties(output, { contents: { value: new TextEncoder().encode(next), configurable: true, enumerable: true }, text: { value: next, configurable: true, enumerable: true } })
      }
      return
    }
    for (const path of Object.keys(result.metafile.outputs)) {
      if (!/\.(?:[cm]?js|css)$/.test(path)) continue
      const file = resolve(from, path)
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8')
      const next = renamed(text, names)
      if (next !== text) writeFileSync(file, next)
    }
  })
}
