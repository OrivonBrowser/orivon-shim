/**
 * Proves the package as a consumer gets it: `npm pack` makes the tarball, a local registry
 * serves it as npm's would a published package, a scratch project installs it beside
 * esbuild, and the example server (examples/node-server/) is bundled there. The bundle
 * must exist, hold no Node builtin import the shim did not take over, carry the MIT notice
 * once, and have `sqlite3.wasm` beside it. Every package the shim reaches must be installed at the version
 * npm-shrinkwrap.json names, so a consumer bundles the tree this repository tests.
 *
 *   node scripts/pack-smoke.mjs
 *   node scripts/pack-smoke.mjs --git [<commit>]   installs `git+file://` of this checkout, which npm gives no shrinkwrap
 *
 * It installs the dependencies from the npm registry, so it needs the network; the unit tests
 * do not run it. It catches what a test that reads the checkout cannot: a file `files` leaves
 * out of the package, a dependency the shim needs but does not declare, an export that does
 * not resolve once the package lives under `node_modules`, a dependency resolved afresh.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { builtinModules, createRequire } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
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

/**
 * What is wrong with the MIT notice in a bundle of the shim, or undefined when it is there once. The notice is a legal comment
 * the plugin adds, so that a bundle holding the shim's code carries the copyright and permission notice the licence asks for.
 * Its copyright line must be the one in the LICENSE of the package the bundle was built with.
 *
 * @param {string} code the bundle's text, with any `.LEGAL.txt` esbuild wrote beside it
 * @param {string} license the LICENSE of the installed package
 * @returns {string | undefined}
 */
export function noticeProblem (code, license) {
  const copyright = /^Copyright .+$/m.exec(license)?.[0]
  if (copyright === undefined) return 'the installed LICENSE has no copyright line'
  const found = code.split(`@orivon/shim, MIT License. ${copyright}.`).length - 1
  return found === 1 ? undefined : `the bundle carries the MIT notice ${found} times, not once`
}

/** The directories Node searches for a package asked for from `fromDir`, nearest first. `resolve.paths` answers null for the name of a builtin, so the probe is not one. */
function lookupPaths (fromDir) {
  return createRequire(join(fromDir, 'lookup.js')).resolve.paths('orivon-shim-pack-smoke') ?? []
}

/** The real directory of the package `name` as Node finds it from `fromDir`, or undefined. */
function installedAt (name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join(base, name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
  }
  return undefined
}

/** The shrinkwrap entry `name` resolves to for the package at `key`, found as Node finds a package: in its own node_modules, then each enclosing one. */
function shrinkwrapEntryFor (packages, key, name) {
  for (let at = key; ; ) {
    const candidate = `${at === '' ? '' : `${at}/`}node_modules/${name}`
    if (packages[candidate] !== undefined) return candidate
    if (at === '') return undefined
    const inner = at.lastIndexOf('node_modules/')
    at = inner <= 0 ? '' : at.slice(0, inner - 1)
  }
}

/**
 * The packages reached from the installed `@orivon/shim` (its `dependencies` and `optionalDependencies`, then theirs, each
 * found as Node finds it from the directory of the package that asks) whose installed version is not the one the
 * shrinkwrap names for the same package from the same place in its tree. Where npm hoists a package does not matter, what
 * is installed does.
 *
 * @param {string} installedDir the installed package's directory
 * @param {{ packages: Record<string, { version?: string, optional?: boolean }> }} shrinkwrap the npm-shrinkwrap.json it ships
 * @returns {string[]}
 */
export function shrinkwrapMismatches (installedDir, shrinkwrap) {
  const problems = []
  const visited = new Set()
  const walk = (dir, key) => {
    const id = `${dir}\0${key}`
    if (visited.has(id)) return
    visited.add(id)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    for (const name of [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})]) {
      const found = installedAt(name, dir)
      const entry = shrinkwrapEntryFor(shrinkwrap.packages, key, name)
      const named = entry === undefined ? undefined : shrinkwrap.packages[entry]
      if (found === undefined) {
        if (named !== undefined && named.optional !== true) problems.push(`${name}: not installed for ${manifest.name}, the shrinkwrap has ${named.version} (${entry})`)
        continue
      }
      const version = JSON.parse(readFileSync(join(found, 'package.json'), 'utf8')).version
      if (entry === undefined || named === undefined) problems.push(`${name}: installed ${version} for ${manifest.name}, the shrinkwrap has no entry for it`)
      else if (named.version !== version) problems.push(`${name}: installed ${version} for ${manifest.name}, the shrinkwrap has ${named.version} (${entry})`)
      if (entry !== undefined) walk(found, entry)
    }
  }
  walk(realpathSync(installedDir), '')
  return problems
}

/** `npm`, which on Windows is a `.cmd` file only a shell starts. */
function npm (args, cwd) {
  return execFileSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'inherit'] })
}

const execFileAsync = promisify(execFile)

/** `npm install` that leaves this process free to answer a registry it started. */
async function npmInstall (args, cwd) {
  try {
    await execFileAsync('npm', ['install', '--no-audit', '--no-fund', ...args], { cwd, shell: process.platform === 'win32' })
  } catch (failure) {
    throw new Error(`npm install ${args.join(' ')} failed:\n${failure.stderr ?? failure.message}`)
  }
}

/**
 * A registry that serves `@orivon/shim` and nothing else, the way npm's would after the tarball is published: its metadata
 * says `_hasShrinkwrap` when the tarball holds `npm-shrinkwrap.json`, which the real registry works out the same way, and
 * is the one thing that makes npm apply a dependency's shrinkwrap. (npm applies none to a tarball or a git install.)
 */
async function serveAsRegistry (tarball, manifest, hasShrinkwrap) {
  const bytes = readFileSync(tarball)
  const server = createServer((request, response) => {
    if (request.url?.endsWith('.tgz') === true) {
      response.setHeader('content-type', 'application/octet-stream')
      response.end(bytes)
      return
    }
    if (!/^\/@orivon(?:\/|%2f)shim$/i.test(request.url ?? '')) {
      response.statusCode = 404
      response.end('{}')
      return
    }
    const { port } = server.address()
    const dist = {
      tarball: `http://127.0.0.1:${port}/@orivon/shim/-/shim-${manifest.version}.tgz`,
      integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
      shasum: createHash('sha1').update(bytes).digest('hex')
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({
      name: manifest.name,
      'dist-tags': { latest: manifest.version },
      versions: { [manifest.version]: { ...manifest, _hasShrinkwrap: hasShrinkwrap, dist } },
      time: { [manifest.version]: new Date().toISOString() }
    }))
  })
  await new Promise((resolveListening) => server.listen(0, '127.0.0.1', resolveListening))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

/**
 * Installs the package into a scratch project as a consumer would and judges what npm put there. The default form is the
 * registry's: the tarball served as npm would serve a published one, so that npm applies the shrinkwrap it holds.
 *
 * @param {{ git?: string }} [options] `git`: a commit of this checkout to install as `git+file://` instead, the form a
 *   consumer uses before the package is published. npm applies no shrinkwrap to it, so the tree it installs differs.
 * @returns {Promise<string[]>} what failed, empty when the installed package builds the example from the shrinkwrapped tree.
 */
export async function packSmoke (options = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-pack-smoke-'))
  let registry
  try {
    const project = join(scratch, 'project')
    mkdirSync(project)
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'pack-smoke', private: true, type: 'module' }))
    if (options.git === undefined) {
      const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', scratch], ROOT))[0]
      const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
      registry = await serveAsRegistry(join(scratch, packed.filename), manifest, packed.files.some((file) => file.path === 'npm-shrinkwrap.json'))
      await npmInstall([`--@orivon:registry=${registry.url}`, `@orivon/shim@${manifest.version}`, ESBUILD], project)
    } else {
      await npmInstall([`git+${pathToFileURL(ROOT).href.replace(/\/$/, '')}#${options.git}`, ESBUILD], project)
    }

    const example = join(project, 'example')
    cpSync(join(ROOT, 'examples', 'node-server'), example, { recursive: true, filter: (path) => !/[\\/]dist$/.test(path) })
    execFileSync(process.execPath, [join(example, 'build.mjs')], { cwd: project, stdio: 'inherit' })

    const problems = []
    const installed = join(project, 'node_modules', '@orivon', 'shim')
    const shipped = join(installed, 'npm-shrinkwrap.json')
    if (!existsSync(shipped)) problems.push('the installed package has no npm-shrinkwrap.json')
    else {
      if (options.git === undefined && readFileSync(shipped, 'utf8') !== readFileSync(join(ROOT, 'npm-shrinkwrap.json'), 'utf8')) problems.push('the installed npm-shrinkwrap.json is not this checkout\'s')
      for (const mismatch of shrinkwrapMismatches(installed, JSON.parse(readFileSync(shipped, 'utf8')))) problems.push(`off the shrinkwrap: ${mismatch}`)
    }
    const bundle = join(example, 'dist', 'server.mjs')
    if (!existsSync(bundle)) problems.push('the bundle dist/server.mjs was not written')
    else {
      const left = unresolvedBuiltins(readFileSync(bundle, 'utf8'))
      if (left.length > 0) problems.push(`the bundle still imports Node builtins: ${left.join(', ')}`)
      const notice = noticeProblem(readFileSync(bundle, 'utf8'), readFileSync(join(installed, 'LICENSE'), 'utf8'))
      if (notice !== undefined) problems.push(notice)
    }
    if (!existsSync(join(example, 'dist', 'sqlite3.wasm'))) problems.push('sqlite3.wasm is not beside the bundle')
    return problems
  } finally {
    registry?.close()
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (isInvokedDirectly(import.meta.url)) {
  const at = process.argv.indexOf('--git')
  const git = at === -1 ? undefined : (process.argv[at + 1] ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim())
  const problems = await packSmoke(git === undefined ? {} : { git })
  const form = git === undefined ? 'The packed package, served as a registry serves it,' : `The package installed from git ${git.slice(0, 12)}`
  if (problems.length > 0) {
    console.error(`\n${form} does not build the example as the repository tests it:\n\n${problems.map((p) => `  ${p}`).join('\n')}\n`)
    process.exit(1)
  }
  console.log(`${form} builds examples/node-server (a bundle with no Node builtin import and the MIT notice once, sqlite3.wasm beside it) from the tree npm-shrinkwrap.json names.`)
}
