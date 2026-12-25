// The `replace` option (esbuild-plugin.ts, README.md): npm packages answered by modules of the build's own. Like the
// plugin, this file is erasable TypeScript that imports only `node:` modules and files of this folder.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Replacement } from './esbuild-plugin.ts'

export interface ReplacedPackages {
  /** The names, none where the option holds none. */
  readonly names: readonly string[]
  /** The module that answers the import of `name` written in `importer`, or undefined where the package is bundled as it is. */
  readonly answer: (name: string, resolveDir: string, importer: string) => string | undefined
  /** Whether `file` is a module that answers for a package. */
  readonly holds: (file: string) => boolean
  /** What a bundle calls the wrapper of such a module: its package and the place in it, never a place on the disk. */
  readonly nameOf: (file: string) => string
}

export interface ReplaceHost {
  readonly workingDir: string
  /** Names the shim answers itself, which a caller may not take. */
  readonly reserved: (name: string) => boolean
  readonly packageOf: (file: string) => { readonly dir: string, readonly name: string } | undefined
  readonly shimTree: (file: string) => boolean
}

/** A package's name, with or without a path inside it. */
const PACKAGE_NAME = /^(?:@[^./\\:]+[^/\\:]*\/)?[^./\\@:][^\\:]*$/

/** The package's name in `name`, which may hold a path inside the package. */
const rootOf = (name: string): string => name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')

/** The version of the package `name` that Node finds from `folder`, read off the disk. */
function installedVersion (name: string, folder: string): string | undefined {
  for (let dir = folder; ; dir = dirname(dir)) {
    const manifest = join(dir, 'node_modules', name, 'package.json')
    if (existsSync(manifest)) return (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version
    if (dirname(dir) === dir) return undefined
  }
}

interface Row { readonly file: string, readonly since: number | undefined, readonly wrapper: string }

/**
 * The rows of `replace`, checked: a name the shim answers itself, one that is no package name, a file that does not
 * exist and a `since` that is no whole number are each an error that says so. A relative file is taken from the
 * build's working folder.
 */
export function replacedPackages (replace: Readonly<Record<string, string | Replacement>> | undefined, host: ReplaceHost): ReplacedPackages {
  const rows = new Map<string, Row>()
  const taken = new Map<string, string>()
  const app = host.packageOf(join(host.workingDir, 'package.json'))?.dir

  /** `<package>/<path in it>`, or the path from the working folder for a file of no package. Two files of one name are told apart. */
  const wrapperOf = (file: string): string => {
    const owner = host.packageOf(file)
    const path = relative(owner?.dir ?? realpathSync(host.workingDir), file).split(sep).join('/')
    // The wrapper is CommonJS, which esbuild takes a name in `.mjs` not to be, whatever the text.
    const name = (owner === undefined ? path : `${owner.name}/${path}`).replace(/\.m([jt]s)$/, '.$1')
    let free = name
    for (let count = 2; taken.has(free) && taken.get(free) !== file; count++) free = `${name}~${count}`
    taken.set(free, file)
    return free
  }

  for (const name of Object.keys(replace ?? {}).sort()) {
    const given = replace![name]!
    const { file, since } = typeof given === 'string' ? { file: given, since: undefined } : given
    if (host.reserved(name)) throw new Error(`replace: '${name}' is answered by the Orivon shim itself and cannot be replaced`)
    if (!PACKAGE_NAME.test(name)) throw new Error(`replace: '${name}' is not the name of an npm package`)
    if (since !== undefined && !Number.isInteger(since)) throw new Error(`replace: '${name}': since must be a major version, a whole number`)
    const path = resolve(host.workingDir, file)
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`replace: '${name}': no file ${file}`)
    const real = realpathSync(path)
    rows.set(name, { file: real, since, wrapper: wrapperOf(real) })
  }

  const files = new Map([...rows.values()].map((row) => [row.file, row.wrapper]))
  /** A module of the replacing package asks for the package it stands for. The app's own package is no such package. */
  const own = (file: string, importer: string): boolean => {
    if (importer === file) return true
    const owner = host.packageOf(file)?.dir
    return owner !== undefined && owner !== app && host.packageOf(importer)?.dir === owner
  }

  return {
    names: [...rows.keys()],
    answer: (name, resolveDir, importer) => {
      const row = rows.get(name)
      if (row === undefined || host.shimTree(importer) || own(row.file, importer)) return undefined
      if (row.since !== undefined && !(Number.parseInt(installedVersion(rootOf(name), resolveDir) ?? '', 10) >= row.since)) return undefined
      return row.file
    },
    holds: (file) => files.has(file),
    nameOf: (file) => files.get(file)!
  }
}
