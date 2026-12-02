/**
 * Proves the package as a consumer gets it: `npm pack` makes the tarball, a local registry
 * serves it as npm's would a published package, a scratch project installs it beside
 * esbuild, and the example server (examples/node-server/) is bundled there. The bundle
 * must exist, hold no Node builtin import the shim did not take over, carry the MIT notice
 * once, and have `sqlite3.wasm` beside it. The tarball must hold no `npm-shrinkwrap.json`
 * (npm installs every entry of a dependency's shrinkwrap, dev dependencies included), and
 * none of the package's `devDependencies` may be installed beneath it.
 *
 *   node scripts/pack-smoke.mjs
 *   node scripts/pack-smoke.mjs --git [<commit>]   installs `git+file://` of this checkout, the form used before a version is published
 *
 * It installs the dependencies from the npm registry, so it needs the network; the unit tests
 * do not run it. It catches what a test that reads the checkout cannot: a file `files` leaves
 * out of the package, a dependency the shim needs but does not declare, an export that does
 * not resolve once the package lives under `node_modules`, a file that makes an install pull in
 * the repository's development tree.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { builtinModules } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

/**
 * What is wrong with the files a package ships, or undefined when it holds no `npm-shrinkwrap.json`. npm installs every entry of a
 * dependency's shrinkwrap, dev dependencies included, so one in the package puts the repository's whole development tree under
 * `node_modules/@orivon/shim/node_modules` in every project that installs it.
 *
 * @param {string[]} paths the files of the package, relative to its root
 * @returns {string | undefined}
 */
export function shrinkwrapProblem (paths) {
  return paths.includes('npm-shrinkwrap.json') ? 'the package ships npm-shrinkwrap.json, which npm installs in full, dev dependencies included' : undefined
}

/**
 * The `devDependencies` of a package that are installed beneath it, in its own `node_modules`. A consumer's install of the
 * package brings its `dependencies` and nothing of its `devDependencies`; a name that is also a dependency is left out, as npm
 * may place a dependency there.
 *
 * @param {string} installedDir the installed package's directory
 * @param {{ dependencies?: Record<string, string>, optionalDependencies?: Record<string, string>, devDependencies?: Record<string, string> }} manifest the installed package's package.json
 * @returns {string[]}
 */
export function devDependenciesBeneath (installedDir, manifest) {
  const needed = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})])
  return Object.keys(manifest.devDependencies ?? {}).filter((name) => !needed.has(name) && existsSync(join(installedDir, 'node_modules', name)))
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
 * says `_hasShrinkwrap` of the tarball, as the real registry's does, and npm applies a dependency's shrinkwrap only when that is
 * true. A package that ships one therefore installs its whole development tree here, for `devDependenciesBeneath` to find.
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
 * registry's: the tarball served as npm would serve a published one.
 *
 * @param {{ git?: string }} [options] `git`: a commit of this checkout to install as `git+file://` instead, the form a
 *   consumer uses before the package is published.
 * @returns {Promise<string[]>} what failed, empty when the package ships no shrinkwrap, installs no development dependency
 *   beneath it, and builds the example.
 */
export async function packSmoke (options = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-pack-smoke-'))
  let registry
  try {
    const project = join(scratch, 'project')
    mkdirSync(project)
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'pack-smoke', private: true, type: 'module' }))
    const problems = []
    const installed = join(project, 'node_modules', '@orivon', 'shim')
    // The tarball's files; a git install has no tarball of its own, so the installed package's top level stands in.
    let packedPaths
    if (options.git === undefined) {
      const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', scratch], ROOT))[0]
      const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
      packedPaths = packed.files.map((file) => file.path)
      registry = await serveAsRegistry(join(scratch, packed.filename), manifest, packedPaths.includes('npm-shrinkwrap.json'))
      await npmInstall([`--@orivon:registry=${registry.url}`, `@orivon/shim@${manifest.version}`, ESBUILD], project)
    } else {
      await npmInstall([`git+${pathToFileURL(ROOT).href.replace(/\/$/, '')}#${options.git}`, ESBUILD], project)
    }

    const example = join(project, 'example')
    cpSync(join(ROOT, 'examples', 'node-server'), example, { recursive: true, filter: (path) => !/[\\/]dist$/.test(path) })
    execFileSync(process.execPath, [join(example, 'build.mjs')], { cwd: project, stdio: 'inherit' })

    const shipped = shrinkwrapProblem(packedPaths ?? readdirSync(installed))
    if (shipped !== undefined) problems.push(shipped)
    const beneath = devDependenciesBeneath(installed, JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')))
    if (beneath.length > 0) problems.push(`devDependencies installed beneath @orivon/shim: ${beneath.join(', ')}`)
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
    console.error(`\n${form} is not what a consumer needs:\n\n${problems.map((p) => `  ${p}`).join('\n')}\n`)
    process.exit(1)
  }
  console.log(`${form} builds examples/node-server (a bundle with no Node builtin import and the MIT notice once, sqlite3.wasm beside it), ships no npm-shrinkwrap.json and installs no devDependency beneath it.`)
}
