/**
 * Proves the package as a consumer gets it: `npm pack` makes the tarball, a scratch
 * project installs it beside esbuild, and the example server (examples/node-server/)
 * is bundled there. The bundle must exist, hold no Node builtin import the shim did
 * not take over, and have `sqlite3.wasm` beside it.
 *
 *   node scripts/pack-smoke.mjs
 *
 * It installs from the npm registry, so it needs the network; the unit tests do not run
 * it. It catches what a test that reads the checkout cannot: a file `files` leaves out of
 * the package, a dependency the shim needs but does not declare, an export that does not
 * resolve once the package lives under `node_modules`.
 */
import { execFileSync } from 'node:child_process'
import { builtinModules } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isInvokedDirectly } from './cli.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
/** The esbuild the shim's tests run with: the version a consumer is known to work against. */
const ESBUILD = 'esbuild@0.25.12'

const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]))
const STATIC_IMPORT = /^\s*(?:import|export)\b[^\n;]*?\bfrom\s*(["'])([^"']+)\1|^\s*import\s*(["'])([^"']+)\3/gm
const CALLED_IMPORT = /(?<![\w$.])(?:__require|require|import)\s*\(\s*(["'])([^"']+)\1\s*\)/g

/**
 * The Node builtins a bundle still imports, by static `import`/`export ... from` or by a
 * `require()`/`import()` call. With the shim's plugin every one is bundled away, so any found
 * is a builtin the bundle would load from Node and fail on in the browser.
 */
export function unresolvedBuiltins (code) {
  const found = new Set()
  for (const match of code.matchAll(STATIC_IMPORT)) found.add(match[2] ?? match[4])
  for (const match of code.matchAll(CALLED_IMPORT)) found.add(match[2])
  return [...found].filter((specifier) => BUILTINS.has(specifier)).sort()
}

/** `npm`, which on Windows is a `.cmd` file only a shell starts. */
function npm (args, cwd) {
  return execFileSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'inherit'] })
}

/** @returns {string[]} what failed, empty when the packed package builds the example. */
export function packSmoke () {
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-pack-smoke-'))
  try {
    const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', scratch], ROOT))
    const tarball = join(scratch, packed[0].filename)

    const project = join(scratch, 'project')
    mkdirSync(project)
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'pack-smoke', private: true, type: 'module' }))
    npm(['install', '--no-audit', '--no-fund', tarball, ESBUILD], project)

    const example = join(project, 'example')
    cpSync(join(ROOT, 'examples', 'node-server'), example, { recursive: true, filter: (path) => !/[\\/]dist$/.test(path) })
    execFileSync(process.execPath, [join(example, 'build.mjs')], { cwd: project, stdio: 'inherit' })

    const problems = []
    const bundle = join(example, 'dist', 'server.mjs')
    if (!existsSync(bundle)) problems.push('the bundle dist/server.mjs was not written')
    else {
      const left = unresolvedBuiltins(readFileSync(bundle, 'utf8'))
      if (left.length > 0) problems.push(`the bundle still imports Node builtins: ${left.join(', ')}`)
    }
    if (!existsSync(join(example, 'dist', 'sqlite3.wasm'))) problems.push('sqlite3.wasm is not beside the bundle')
    return problems
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (isInvokedDirectly(import.meta.url)) {
  const problems = packSmoke()
  if (problems.length > 0) {
    console.error(`\nThe packed package does not build the example:\n\n${problems.map((p) => `  ${p}`).join('\n')}\n`)
    process.exit(1)
  }
  console.log('The packed package builds examples/node-server: a bundle with no Node builtin import, sqlite3.wasm beside it.')
}
