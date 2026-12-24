// What a build with the plugin costs, and how often esbuild has to ask it something.
//
//   node scripts/plugin-bench.mjs [--runs 5] [--pages one-line,dependencies] [--bundlers esbuild-wasm,esbuild] [--counts]
//
// For each of `modules` and `role` (src/shim/bundler/README.md) and each page it prints the middle of `--runs` wall
// times, each in a fresh Node process as a developer's build runs, then the calls esbuild made to the plugin: `onResolve`
// and `onLoad` by filter, `build.resolve` and `build.transform` calls the plugin made back, and the builds it started.
// `--counts` also lists the calls by filter. `--plugin <file>` measures another copy of the plugin.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const SELF = fileURLToPath(import.meta.url)
const PLUGIN = fileURLToPath(new URL('../src/shim/bundler/index.js', import.meta.url))
export const MODULES = ['bundled', 'shared']
export const ROLES = ['page', 'main', 'preload', 'process']

/** A page that asks for one built-in. */
export const ONE_LINE = "import { readFileSync } from 'node:fs'\nreadFileSync('a')\n"

/**
 * Writes a page of about 2 MB of installed packages into `dir`: forty packages of ten files each, which import their
 * own files by relative path, one another by name, and a few built-ins, as installed packages do.
 */
export function writeDependencyPage (dir) {
  const PACKAGES = 40
  const FILES = 10
  const filler = Array.from({ length: 70 }, (_, at) => `export function helper${at} (value) { return String(value).padStart(${at % 9}, '-') + ${at} }`).join('\n')
  const builtins = ['events', 'util', 'path', 'buffer']
  const page = []
  for (let p = 0; p < PACKAGES; p++) {
    const root = join(dir, 'node_modules', `dep-${p}`)
    mkdirSync(join(root, 'lib'), { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: `dep-${p}`, version: '1.0.0', type: 'module', main: 'index.js' }))
    for (let f = 0; f < FILES; f++) {
      const lines = [`import * as built from '${builtins[(p + f) % builtins.length]}'`]
      if (f + 1 < FILES) lines.push(`import { own as next } from './file-${f + 1}.js'`)
      if (f === 0 && p + 1 < PACKAGES) lines.push(`import { own as other } from 'dep-${p + 1}'`)
      const uses = ['built', ...(f + 1 < FILES ? ['next'] : []), ...(f === 0 && p + 1 < PACKAGES ? ['other'] : [])]
      lines.push(filler, `export const own = [${uses.join(', ')}, ${Array.from({ length: 70 }, (_, at) => `helper${at}(${p})`).join(', ')}]`)
      writeFileSync(join(root, 'lib', `file-${f}.js`), lines.join('\n'))
    }
    writeFileSync(join(root, 'index.js'), "export * from './lib/file-0.js'\n")
    page.push(`import { own as d${p} } from 'dep-${p}'`)
  }
  page.push(`console.log(${Array.from({ length: PACKAGES }, (_, p) => `d${p}`).join(', ')})`)
  writeFileSync(join(dir, 'page.js'), page.join('\n') + '\n')
}

const PAGES = {
  'one-line': (dir) => writeFileSync(join(dir, 'page.js'), ONE_LINE),
  dependencies: writeDependencyPage
}

/** `plugin` with every call esbuild makes to it, and every call it makes back, counted into `counts`. */
export function counted (plugin, counts) {
  const bump = (key) => { counts[key] = (counts[key] ?? 0) + 1 }
  return {
    name: plugin.name,
    setup (build) {
      const nested = (settings) => ({ ...settings, plugins: (settings.plugins ?? []).map((each) => each.name === plugin.name ? counted(each, counts) : each) })
      const api = { ...build.esbuild, build: (settings) => { bump('build'); return build.esbuild.build(nested(settings)) }, transform: (...given) => { bump('transform'); return build.esbuild.transform(...given) } }
      const hook = (kind) => (options, run) => build[kind](options, (args) => { bump(`${kind} ${options.namespace ?? ''} ${options.filter.source}`); return run(args) })
      return plugin.setup({
        initialOptions: build.initialOptions,
        esbuild: api,
        onStart: (run) => build.onStart(run),
        onEnd: (run) => build.onEnd(run),
        onDispose: (run) => build.onDispose(run),
        onResolve: hook('onResolve'),
        onLoad: hook('onLoad'),
        resolve: (...given) => { bump('resolve'); return build.resolve(...given) }
      })
    }
  }
}

/** One build in this process: its wall time from before esbuild and the plugin load, and the calls where asked. */
async function child ({ dir, bundler, modules, role, plugin, count }) {
  const started = performance.now()
  const esbuild = createRequire(SELF)(bundler)
  const { orivonShimPlugin } = await import(pathToFileURL(plugin).href)
  const counts = {}
  const made = orivonShimPlugin({ modules, role })
  const result = await esbuild.build({ absWorkingDir: dir, entryPoints: ['page.js'], bundle: true, write: false, outfile: 'out.js', logLevel: 'silent', format: 'esm', platform: 'browser', plugins: [count ? counted(made, counts) : made] })
  const ms = performance.now() - started
  await esbuild.stop?.()
  process.stdout.write(JSON.stringify({ ms, bytes: result.outputFiles.reduce((sum, file) => sum + file.contents.length, 0), counts }))
}

/** A build takes seconds: one still running after this long has stalled, and is said so and run once more. */
const LIMIT = 120_000

function run (request, again = false) {
  try {
    return JSON.parse(execFileSync(process.execPath, [SELF, '--child', JSON.stringify(request)], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: LIMIT, killSignal: 'SIGKILL' }))
  } catch (failure) {
    if (failure.code !== 'ETIMEDOUT' || again) throw failure
    console.error(`STALLED after ${String(LIMIT / 1000)} s, run again: ${request.bundler} ${request.modules} ${request.role} ${request.count === true ? '(counted)' : ''}`)
    return run(request, true)
  }
}

const middle = (values) => [...values].sort((a, b) => a - b)[values.length >> 1]
const total = (counts, kind) => Object.entries(counts).filter(([key]) => key.startsWith(`${kind} `) || key === kind).reduce((sum, [, value]) => sum + value, 0)

async function main () {
  const { values } = parseArgs({ options: { child: { type: 'string' }, runs: { type: 'string', default: '5' }, pages: { type: 'string', default: Object.keys(PAGES).join() }, bundlers: { type: 'string', default: 'esbuild-wasm,esbuild' }, modules: { type: 'string', default: MODULES.join() }, roles: { type: 'string', default: ROLES.join() }, plugin: { type: 'string', default: PLUGIN }, counts: { type: 'boolean', default: false } } })
  if (values.child !== undefined) return await child(JSON.parse(values.child))
  const runs = Number(values.runs)
  console.log('page | bundler | modules | role | seconds | onResolve | onLoad | resolve | transform | builds | bytes')
  for (const page of values.pages.split(',')) {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-plugin-bench-'))
    try {
      PAGES[page](dir)
      for (const bundler of values.bundlers.split(',')) {
        for (const modules of values.modules.split(',')) {
          for (const role of values.roles.split(',')) {
            const request = { dir, bundler, modules, role, plugin: values.plugin }
            const seconds = middle(Array.from({ length: runs }, () => run(request).ms)) / 1000
            const { counts, bytes } = run({ ...request, count: true })
            console.log([page, bundler, modules, role, seconds.toFixed(2), total(counts, 'onResolve'), total(counts, 'onLoad'), total(counts, 'resolve'), total(counts, 'transform'), total(counts, 'build'), bytes].join(' | '))
            if (values.counts) for (const [key, value] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`    ${value}  ${key}`)
          }
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] === SELF) await main()
