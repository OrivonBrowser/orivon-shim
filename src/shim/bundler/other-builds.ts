// What `orivon-shim/vite` and `orivon-shim/webpack` (vite.js, webpack.js) take from the esbuild plugin's steps, for a
// build whose resolver, loaders and outputs are not esbuild's: the name a file has in the program, the scripts it starts
// as children and threads, and the files a site serves beside its pages. Like the plugin, this file is erasable
// TypeScript that imports only `node:` modules.

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { forkTargets, outputName, withServed } from './child-modules.ts'
import { placeName } from './places.ts'
import { fileUrlReads } from './program-identity.ts'
import { fileAt } from './program-platform.ts'
import { maskSource } from './source-mask.ts'
import { afterPrologue } from './source-pass.ts'
import { AGENT_NAME, RUN_NAME } from './sync-agent.ts'

const RUNNER_NAME = 'orivon-node.js'
const NAMED = /__dirname|__filename|import\.meta\.(?:url|dirname|filename)/
const STARTS = /worker|thread|child_process|\bfork\s*\(|\b(?:spawn|execFile)(?:Sync)?\s*\(/i

/** The page's helper for synchronous calls, the module it runs a synchronous child with, and what `node -e` runs in. The second is built with dist/. */
export function helperFiles (packageRoot: string, project: string): readonly { readonly name: string, readonly path: string }[] {
  const shim = join(packageRoot, 'src', 'shim')
  let run = join(packageRoot, 'dist', RUN_NAME)
  // A plugin loaded from a checkout: the package the site itself installed was built.
  if (!existsSync(run)) {
    try { run = join(dirname(createRequire(join(project, 'package.json')).resolve('orivon-shim/aliases')), RUN_NAME) } catch {}
  }
  return [
    { name: AGENT_NAME, path: join(shim, 'fs', 'sync-agent-worker.js') },
    { name: RUNNER_NAME, path: join(shim, 'child-process', 'node-runner.js') },
    ...existsSync(run) ? [{ name: RUN_NAME, path: run }] : []
  ]
}

/** True where `mask` gives `name` a value of its own: a declaration, or a parameter of a function or a wrapper. */
function binds (mask: string, name: string): boolean {
  return new RegExp(`(?:\\b(?:var|let|const|import)\\s|,)[\\s{]*${name}\\s*(?:=(?!=)|[,;}]|$)|\\([^()]*\\b${name}\\b[^()]*\\)\\s*(?:=>|\\{)`, 'm').test(mask)
}

/** `source` with the file's own path in place of each name for it. No line moves. */
function named (source: string, place: string, virtualRoot: string): string {
  if (!NAMED.test(source)) return source
  const mask = maskSource(source)
  const filename = `${virtualRoot}/${place}`
  const folder = posix.dirname(filename)
  const edits = [
    ...fileUrlReads(source, mask).map((at) => ({ at, length: 'import.meta.url'.length, text: `file://${encodeURI(filename)}` })),
    ...[...mask.matchAll(/(?<![\w$.])import\.meta\.(dirname|filename)(?![\w$])/g)].map((match) => ({ at: match.index, length: match[0].length, text: match[1] === 'dirname' ? folder : filename }))
  ].sort((a, b) => b.at - a.at)
  let code = source
  for (const { at, length, text } of edits) code = `${code.slice(0, at)}(${JSON.stringify(text)})${code.slice(at + length)}`
  const free = (['__dirname', '__filename'] as const).filter((name) => new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(mask) && !binds(mask, name))
  return free.length === 0 ? code : afterPrologue(code, `var ${free.map((name) => `${name} = ${JSON.stringify(name === '__dirname' ? folder : filename)}`).join(', ')};`)
}

/**
 * `source` with each `process.env` read as the program runs. Vite writes `{}` for it in a build, so a child would not see
 * the environment it was started with; `NODE_ENV`, which a build knows, is left to it, and so is a `process` of the file's own. Vite
 * reads `globalThis.process?.env` as the same words, so it is asked for by name.
 */
export function withEnvironment (source: string): string {
  if (!source.includes('process.env')) return source
  const mask = maskSource(source)
  if (binds(mask, 'process')) return source
  let code = source
  for (const { index, 0: text } of [...mask.matchAll(/(?<![\w$.])process\.env(?![\w$])(?!\s*\.\s*NODE_ENV\b)(?!\s*=(?!=))/g)].reverse()) code = `${code.slice(0, index)}(Reflect.get(globalThis,"process")?.env??{})${code.slice(index + text.length)}`
  return code
}

/** `output` is where the script's own bundle goes, below the site's root; `served` the paths the program asks for it by. */
export interface Started { readonly file: string, readonly output: string, readonly served: readonly string[] }

/** `address` answers the expression of where a script's bundle is served, or undefined for a script the build cannot place. */
export function adapted (source: string, file: string, root: string, virtualRoot: string, address: (script: Started) => string | undefined): string | undefined {
  const code = named(source, placeName(root, file), virtualRoot)
  if (!STARTS.test(source)) return code === source ? undefined : code
  const servedPath = (path: string): string => `${virtualRoot}/${placeName(root, path)}`
  const entries = new Map<string, string>()
  const found = forkTargets(code, file, root, virtualRoot).filter(({ path, guessed }) => {
    const real = fileAt(path)
    // What a package may start is not known to be started, and one that does not build would stop the site's build.
    if (real === undefined || !/\.[cm]?[jt]sx?$/.test(real) || (guessed === true && /[\\/]node_modules[\\/]/.test(real))) return false
    const served = [...new Set([servedPath(path), servedPath(real)])]
    const at = address({ file: real, output: outputName(path, root), served })
    if (at !== undefined) for (const name of served) entries.set(name, at)
    return true
  })
  const text = withServed(code, found, servedPath)
  const table = [...entries].map(([name, at]) => `(globalThis[Symbol.for("orivon.shim.served")]??=new Map()).set(${JSON.stringify(name)},${at});`).join('')
  return table === '' && text === source ? undefined : afterPrologue(text, table)
}
