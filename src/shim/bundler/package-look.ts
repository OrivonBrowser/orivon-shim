// What the installed packages say about a bare request, read from their folders and manifests: which of them esbuild
// would look in, and which files of theirs it could take. Wherever something else may send the name elsewhere
// (`alias`, tsconfig `paths` and `baseUrl`, a `browser` map of the importer's package, its own name, Yarn's PnP),
// the answer is that only esbuild can say. One look is for one build: nothing is read twice.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import type { BuildOptions } from 'esbuild'

const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.css', '.json']
const ENTRY_FIELDS = ['main', 'module', 'browser', 'jsnext:main']

type Json = Record<string, unknown>
/** One name of tsconfig `paths`: what stands before and after its `*`, where its targets start from, and the targets. */
interface Pattern { readonly before: string, readonly after: string, readonly star: boolean, readonly folder: string, readonly targets: readonly string[] }
interface Redirects { readonly patterns: readonly Pattern[], readonly bases: readonly string[], readonly unknown: boolean }

const NOWHERE: Redirects = { patterns: [], bases: [], unknown: false }

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The strings of an `exports` target, whatever conditions and arrays hold them. */
const leaves = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(leaves) : isObject(value) ? Object.values(value).flatMap(leaves) : []

/** The targets `exports` has for `subpath`, a `*` of a pattern filled in. */
function exported (exports: unknown, subpath: string): string[] {
  const wanted = subpath === '' ? '.' : `./${subpath}`
  if (!isObject(exports) || !Object.keys(exports).some((key) => key.startsWith('.'))) return subpath === '' ? leaves(exports) : []
  return Object.entries(exports).flatMap(([key, value]) => {
    if (key === wanted) return leaves(value)
    const star = key.indexOf('*')
    const before = star === -1 ? key : key.slice(0, star)
    const after = star === -1 ? '' : key.slice(star + 1)
    if ((star === -1 && !key.endsWith('/')) || !wanted.startsWith(before) || !wanted.endsWith(after)) return []
    const middle = wanted.slice(before.length, wanted.length - after.length)
    return leaves(value).map((target) => star === -1 ? `${target}${middle}` : target.replaceAll('*', middle))
  })
}

/** JSON with the comments and trailing commas a tsconfig.json may have. */
function parseLoose (text: string): unknown {
  const outsideStrings = (source: string, pattern: string): string => source.replace(new RegExp(`("(?:\\\\.|[^"\\\\])*")|${pattern}`, 'g'), (_, string: string | undefined) => string ?? ' ')
  return JSON.parse(outsideStrings(outsideStrings(text.replace(/^\uFEFF/, ''), '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'), ',(?=\\s*[}\\]])'))
}

export function packageLook (options: BuildOptions): {
  /** The folders of `node_modules` a request may be found in, nearest first; undefined where only esbuild can say. */
  readonly packagesFor: (request: string, resolveDir: string) => readonly string[] | undefined
  /** Whether a file one of them can answer the request with passes `test`; true where only esbuild can say. */
  readonly mayReach: (request: string, resolveDir: string, test: (file: string) => boolean) => boolean
} {
  const extensions = options.resolveExtensions ?? EXTENSIONS
  const fields = [...new Set([...ENTRY_FIELDS, ...options.mainFields ?? []])]
  const working = options.absWorkingDir ?? process.cwd()
  const memo = <T>(read: (key: string) => T): ((key: string) => T) => {
    const known = new Map<string, T>()
    return (key) => {
      let value = known.get(key)
      if (value === undefined && !known.has(key)) known.set(key, value = read(key))
      return value as T
    }
  }

  const kind = memo((path): 'file' | 'folder' | undefined => {
    try { return statSync(path).isDirectory() ? 'folder' : 'file' } catch { return undefined }
  })
  const names = memo((folder): ReadonlySet<string> => {
    try { return new Set(readdirSync(folder)) } catch { return new Set<string>() }
  })
  const real = memo((path) => options.preserveSymlinks === true ? path : realpathSync(path))
  /** The manifest of a folder: `null` where there is one that cannot be read, which only esbuild is left to judge. */
  const manifest = memo((folder): Json | null | undefined => {
    const path = join(folder, 'package.json')
    if (kind(path) !== 'file') return undefined
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
      return isObject(parsed) ? parsed : null
    } catch {
      return null
    }
  })

  /** What one tsconfig.json or jsconfig.json, and what it extends, may send elsewhere. */
  const redirectsOf = (file: string, seen: Set<string>): Redirects => {
    const unknown = { ...NOWHERE, unknown: true }
    if (seen.has(file)) return NOWHERE
    seen.add(file)
    let parsed: unknown
    try { parsed = parseLoose(readFileSync(file, 'utf8')) } catch { return unknown }
    if (!isObject(parsed)) return unknown
    const inherited = leaves(parsed['extends']).map((named) => {
      const found = extendedFiles(named, dirname(file))
      return found.length === 0 ? unknown : joined(found.map((each) => redirectsOf(each, seen)))
    })
    return joined([compilerRedirects(parsed['compilerOptions'], dirname(file)), ...inherited])
  }

  const compilerRedirects = (given: unknown, folder: string): Redirects => {
    if (!isObject(given)) return NOWHERE
    const { paths, baseUrl } = given
    const patterns = isObject(paths)
      ? Object.entries(paths).map(([key, value]): Pattern => {
        const star = key.indexOf('*')
        const [before, after] = star === -1 ? [key, ''] : [key.slice(0, star), key.slice(star + 1)]
        return { before, after, star: star !== -1, folder, targets: leaves(value) }
      })
      : []
    const base = typeof baseUrl === 'string' ? baseUrl : undefined
    return { patterns, bases: base === undefined || base.includes('$') ? [] : [resolve(folder, base)], unknown: base?.includes('$') === true }
  }

  const joined = (parts: readonly Redirects[]): Redirects =>
    ({ patterns: parts.flatMap((part) => part.patterns), bases: parts.flatMap((part) => part.bases), unknown: parts.some((part) => part.unknown) })

  /** Every file an `extends` may mean: the one at that path, and the one a package's `exports` gives the name. */
  const extendedFiles = (named: string, folder: string): string[] => {
    const forms = (path: string): string | undefined => [path, `${path}.json`, join(path, 'tsconfig.json')].find((each) => kind(each) === 'file')
    if (/^(?:\.|\/|[A-Za-z]:)/.test(named)) return leaves(forms(resolve(folder, named)))
    const found = new Set<string>()
    for (let dir = folder; found.size === 0; dir = dirname(dir)) {
      const direct = forms(join(dir, 'node_modules', named))
      if (direct !== undefined) found.add(direct)
      if (dirname(dir) === dir) break
    }
    try { found.add(createRequire(join(folder, 'tsconfig.json')).resolve(named)) } catch {}
    return [...found].filter((file) => file.endsWith('.json'))
  }

  const given = (): Redirects => {
    let raw: unknown = options.tsconfigRaw
    try { if (typeof raw === 'string') raw = parseLoose(raw) } catch { return { ...NOWHERE, unknown: true } }
    return joined([
      isObject(raw) ? compilerRedirects(raw['compilerOptions'], working) : NOWHERE,
      options.tsconfig === undefined ? NOWHERE : redirectsOf(resolve(working, options.tsconfig), new Set())
    ])
  }

  /** Everything above a folder that may send a bare name elsewhere: every config on the way up, whichever esbuild reads. */
  const above = memo((dir): { redirects: Redirects, own: ReadonlySet<string>, mapped: ReadonlySet<string>, pnp: boolean } => {
    const parent = dirname(dir) === dir ? { redirects: given(), own: new Set<string>(), mapped: new Set<string>(), pnp: false } : above(dirname(dir))
    const here = ['tsconfig.json', 'jsconfig.json'].map((name) => join(dir, name)).filter((file) => kind(file) === 'file')
    const json = manifest(dir)
    const browser = json?.['browser']
    const name = json?.['name']
    return {
      redirects: here.length === 0 ? parent.redirects : joined([parent.redirects, ...here.map((file) => redirectsOf(file, new Set()))]),
      own: typeof name === 'string' ? new Set([...parent.own, name]) : parent.own,
      mapped: isObject(browser) ? new Set([...parent.mapped, ...Object.keys(browser).map((key) => key.replace(/^\.\//, ''))]) : parent.mapped,
      pnp: parent.pnp || json === null || ['.pnp.cjs', '.pnp.js', '.pnp.data.json'].some((file) => kind(join(dir, file)) === 'file')
    }
  })

  const split = (request: string): { name: string, subpath: string } => {
    const parts = request.split('/')
    const taken = request.startsWith('@') ? 2 : 1
    return { name: parts.slice(0, taken).join('/'), subpath: parts.slice(taken).join('/') }
  }

  /** Whether a file may be where a pattern sends the request: where none is, esbuild goes on to `node_modules`. */
  const sentBy = ({ before, after, star, folder, targets }: Pattern, request: string, bases: readonly string[]): boolean => {
    if (star ? request.length < before.length + after.length || !request.startsWith(before) || !request.endsWith(after) : request !== before) return false
    const middle = request.slice(before.length, request.length - after.length)
    return targets.some((target) => target.includes('$') || [folder, ...bases].some((base) => {
      const path = resolve(base, star ? target.replaceAll('*', () => middle) : target)
      // `./a.js` may be written as `a.ts`, so the name is looked for without its ending.
      const stem = basename(path).replace(/\.[cm]?jsx?$/, '')
      return [...names(dirname(path))].some((entry) => entry === stem || entry.startsWith(`${stem}.`))
    }))
  }

  const elsewhere = (request: string, name: string, dir: string): boolean => {
    if (request.startsWith('#') || name === '') return true
    if (Object.keys(options.alias ?? {}).some((key) => request === key || request.startsWith(`${key}/`))) return true
    const { redirects, own, mapped, pnp } = above(dir)
    const first = request.split('/')[0] as string
    return pnp || redirects.unknown || own.has(name) ||
      [...mapped].some((key) => { const bare = key.replace(/\.[cm]?js$/, ''); return request === bare || request === key || request.startsWith(`${bare}/`) }) ||
      redirects.patterns.some((pattern) => sentBy(pattern, request, redirects.bases)) ||
      redirects.bases.some((base) => [first, ...extensions.map((extension) => `${first}${extension}`)].some((entry) => names(base).has(entry)))
  }

  const packagesFor = (request: string, resolveDir: string): readonly string[] | undefined => {
    const { name } = split(request)
    if (elsewhere(request, name, resolveDir)) return undefined
    const modules: string[] = []
    for (let dir = resolveDir; ; dir = dirname(dir)) {
      if (basename(dir) !== 'node_modules') modules.push(join(dir, 'node_modules'))
      if (dirname(dir) === dir) break
    }
    const found: string[] = []
    for (const folder of [...modules, ...(options.nodePaths ?? []).map((path) => resolve(working, path))]) {
      const parent = join(folder, dirname(name))
      const entries = names(parent)
      // A file of that name in `node_modules` is taken as a package is.
      if ([...extensions, '.mjs', '.cjs'].some((extension) => entries.has(`${basename(name)}${extension}`))) return undefined
      if (entries.has(basename(name)) && kind(join(folder, name)) === 'folder') found.push(real(join(folder, name)))
    }
    return found.length === 0 ? undefined : found
  }

  /** Adds the files `path` can stand for: itself, itself with an extension, or what a folder of that name answers. */
  const filesAt = (path: string, into: Set<string>, depth: number): void => {
    const what = kind(path)
    if (what === 'file') into.add(real(path))
    for (const extension of extensions) if (kind(`${path}${extension}`) === 'file') into.add(real(`${path}${extension}`))
    if (what !== 'folder' || depth > 2) return
    for (const extension of extensions) if (kind(join(path, `index${extension}`)) === 'file') into.add(real(join(path, `index${extension}`)))
    const json = manifest(path)
    for (const field of fields) {
      const entry = json?.[field]
      if (typeof entry === 'string' && resolve(path, entry) !== path) filesAt(resolve(path, entry), into, depth + 1)
    }
  }

  const filesOf = memo((key): readonly string[] | undefined => {
    const [dir, subpath] = key.split('\0') as [string, string]
    const json = manifest(dir)
    if (json === null) return undefined
    const files = new Set<string>()
    const browser = json?.['browser']
    for (const value of isObject(browser) ? Object.values(browser) : []) {
      if (typeof value !== 'string') continue
      const before = files.size
      filesAt(resolve(dir, value), files, 0)
      // A value that names no file here names another package.
      if (files.size === before && kind(resolve(dir, value)) === undefined) return undefined
    }
    if (json?.['exports'] !== undefined) {
      for (const target of exported(json['exports'], subpath)) filesAt(resolve(dir, target), files, 0)
    } else if (subpath === '') filesAt(dir, files, 0)
    else filesAt(join(dir, subpath), files, 0)
    return [...files]
  })

  const mayReach = (request: string, resolveDir: string, test: (file: string) => boolean): boolean => {
    const packages = packagesFor(request, resolveDir)
    if (packages === undefined) return true
    const { subpath } = split(request)
    let seen = 0
    for (const dir of packages) {
      const files = filesOf(`${dir}\0${subpath}`)
      if (files === undefined || files.some(test)) return true
      seen += files.length
    }
    // No file at all is something this look does not understand.
    return seen === 0
  }

  return { packagesFor, mayReach }
}
