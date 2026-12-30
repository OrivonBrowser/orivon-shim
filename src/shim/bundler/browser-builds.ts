// A page bundle takes a package's `browser` build. A program written for Node that uses such a package then finds
// Node-only members missing at run time (`pino.destination`), so the build says which packages those are and how to
// take their Node builds. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { PluginBuild } from 'esbuild'
import type { SourceStep } from './source-pass.ts'

/** The built-ins only a program written for Node reaches for; `events`, `path`, `util` and the like are a page's too. */
const SYSTEM = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"](?:node:)?(?:fs|fs\/promises|readline|readline\/promises|child_process|cluster|worker_threads|net|tls|dgram|dns|http2|repl|tty|os)['"]/

/** The folder and name of the installed package that holds `file`. */
function packageOf (file: string): { readonly dir: string, readonly name: string, readonly path: string } | undefined {
  const found = /^(.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+))[\\/](.*)$/.exec(file)
  if (found === null) return undefined
  return { dir: found[1] as string, name: (found[2] as string).replaceAll('\\', '/'), path: (found[3] as string).replaceAll('\\', '/') }
}

const bare = (path: string): string => posix.normalize(path).replace(/\.[cm]?js$/, '')

/** Every file a condition tree can name, split by whether a `browser` condition leads to it. */
function exported (tree: unknown, browser: boolean, found: { browser: Set<string>, other: Set<string> }): void {
  if (typeof tree === 'string') (browser ? found.browser : found.other).add(bare(tree))
  else if (Array.isArray(tree)) for (const branch of tree) exported(branch, browser, found)
  else if (typeof tree === 'object' && tree !== null) {
    for (const [key, branch] of Object.entries(tree)) {
      if (key !== 'types') exported(branch, browser || key === 'browser', found)
    }
  }
}

/** True where `path` of the package at `dir` is what a browser gets in place of another file. */
function isBrowserBuild (dir: string, path: string): boolean {
  let manifest: { browser?: unknown, exports?: unknown, main?: unknown }
  try { manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) } catch { return false }
  const file = bare(path)
  const { browser } = manifest
  if (typeof browser === 'string') {
    const main = bare(typeof manifest.main === 'string' ? manifest.main : 'index.js')
    if (bare(browser) === file && file !== main) return true
  } else if (typeof browser === 'object' && browser !== null) {
    // A file put in another's place; one that only leaves a file out (`false`) has no browser build of it.
    if (Object.values(browser).some((target) => typeof target === 'string' && bare(target) === file)) return true
  }
  const found = { browser: new Set<string>(), other: new Set<string>() }
  exported(manifest.exports, false, found)
  return found.browser.has(file) && !found.other.has(file)
}

/** Registers the warning on `build`, and answers the step that sees each file the build loads. It changes none. */
export function registerBrowserBuildsWarning (build: PluginBuild, shimTree: (file: string) => boolean, taken?: RegExp): SourceStep {
  const loaded = new Set<string>()
  let system = false
  build.onStart(() => { loaded.clear(); system = false })
  build.onEnd(() => {
    if (!system) return
    const names = new Set<string>()
    for (const file of loaded) {
      const found = packageOf(file)
      // A package in `taken` has its Node build here, which may load a browser file of its own beside the Node one.
      if (found !== undefined && taken?.test(found.name) !== true && isBrowserBuild(found.dir, found.path)) names.add(found.name)
    }
    if (names.size === 0) return
    const list = [...names].sort().join(', ')
    return { warnings: [{ text: `${list}: ${names.size === 1 ? 'its browser build is' : 'their browser builds are'} in this bundle; pass builds: 'node' to orivonShimPlugin to take the Node ones` }] }
  })
  return {
    wants: (source, file) => {
      if (packageOf(file) !== undefined) { if (!shimTree(file)) loaded.add(file) }
      else system ||= SYSTEM.test(source)
      return false
    },
    apply: async () => undefined
  }
}
