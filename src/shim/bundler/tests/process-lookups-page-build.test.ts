// What `process.loadEnvFile`, `process.binding` and `process.getBuiltinModule` answer in a bundle a page gets: the plugin
// bundles an app that uses them, and a fresh Node runs it with a working synchronous fs under the slot the fs polyfill
// would set. The words in the app's code make the bundle hold what each needs (named-features.ts), and the modules that
// hold the data hand it to `process` as they load.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const GLOBALS = fileURLToPath(new URL('../../globals.ts', import.meta.url))

// The page's `process`, installed by the program the way the preload installs it, on a target of its own. Node's fs stands in
// for the synchronous fs a page has, through the slot the shim's own fs sets when it loads (the program does not import it).
const PRELUDE = String.raw`
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from ${JSON.stringify(GLOBALS)}
const nodeFs = process.getBuiltinModule('node:fs')
const page = {}
installGlobals({ node: NODE_IDENTITY, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR }, page)
page[Symbol.for('orivon.process.fs')] = { statSync: nodeFs.statSync, readFileSync: nodeFs.readFileSync, writeFileSync: nodeFs.writeFileSync }
const attempt = (fn) => { try { return { value: fn() } } catch (error) { return { threw: String(error.message), code: error.code, name: error.name } } }
const file = process.env.PAGE_ENV_FILE
const out = {}
`

const WITH_MODULES = String.raw`${PRELUDE}
import util from 'util'
import os from 'os'
out.holds = [typeof util.format, typeof os.hostname]
out.loadEnvFile = attempt(() => { page.process.loadEnvFile(file); return page.process.env.PAGE_ENV_KEY })
out.utilBinding = attempt(() => { const binding = page.process.binding('util'); return { keys: Object.keys(binding), map: binding.isMap(new Map()), notMap: binding.isMap({}) } })
out.constantsBinding = attempt(() => { const binding = page.process.binding('constants'); return { keys: Object.keys(binding), os: binding.os === os.constants, fsMissing: binding.fs === undefined, trace: typeof binding.trace.TRACE_EVENT_PHASE_BEGIN, internal: Object.keys(binding.internal) } })
out.osBinding = attempt(() => { const binding = page.process.binding('os'); return { hostname: typeof binding.getHostname(), parallelism: typeof binding.getAvailableParallelism(), information: binding.getOSInformation().length } })
out.getBuiltinModule = attempt(() => typeof page.process.getBuiltinModule('os').hostname)
console.log(JSON.stringify(out))
`

const WORDS_ONLY = String.raw`${PRELUDE}
out.loadEnvFile = attempt(() => { page.process.loadEnvFile(file); return page.process.env.PAGE_ENV_KEY })
out.missingFile = attempt(() => page.process.loadEnvFile(file + '.missing'))
out.utilBinding = attempt(() => Object.keys(page.process.binding('util')).length)
out.constantsBinding = attempt(() => Object.keys(page.process.binding('constants').fs).length > 0)
console.log(JSON.stringify(out))
`

let dir = ''
let withModules: { inputs: string[], out: Record<string, { value?: unknown, threw?: string, code?: string, name?: string }> }
let wordsOnly: typeof withModules

async function bundleAndRun (name: string, program: string): Promise<typeof withModules> {
  const entry = join(dir, `${name}.mjs`)
  writeFileSync(entry, program)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, metafile: true, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    banner: { js: 'globalThis.self = globalThis;' }
  })
  const bundle = join(dir, `${name}-bundle.mjs`)
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24, env: { ...process.env, PAGE_ENV_FILE: join(dir, 'page.env') } })
  if (run.status !== 0) throw new Error(`the ${name} bundle failed: ${run.stderr.slice(0, 600)}`)
  return { inputs: Object.keys(built.metafile.inputs), out: JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as typeof withModules.out }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-process-lookups-'))
  writeFileSync(join(dir, 'page.env'), 'PAGE_ENV_KEY=from the file\n')
  withModules = await bundleAndRun('with-modules', WITH_MODULES)
  wordsOnly = await bundleAndRun('words-only', WORDS_ONLY)
}, 180_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('process lookups in a page bundle that holds the modules with the data', () => {
  it('loadEnvFile reads a file that exists and parses it with util.parseEnv', () => {
    expect(withModules.out['loadEnvFile']).toEqual({ value: 'from the file' })
  })

  it('binding("util") answers the sixteen predicates of Node\'s util binding', () => {
    const answer = withModules.out['utilBinding']?.value as { keys: string[], map: boolean, notMap: boolean }
    expect(answer.keys).toHaveLength(16)
    expect(answer.keys).toContain('isArrayBuffer')
    expect(answer.map).toBe(true)
    expect(answer.notMap).toBe(false)
  })

  it('binding("constants") has Node\'s six groups, and the group of a module the bundle holds is that module\'s table', () => {
    const answer = withModules.out['constantsBinding']?.value as { keys: string[], os: boolean, fsMissing: boolean, trace: string, internal: string[] }
    expect(answer.keys).toEqual(['os', 'fs', 'crypto', 'zlib', 'trace', 'internal'])
    expect(answer.os).toBe(true)
    // The words for loadEnvFile and binding bring `fs` into the bundle, so its group is there.
    expect(answer.fsMissing).toBe(false)
    expect(answer.trace).toBe('number')
    expect(answer.internal).toEqual(['EXTENSIONLESS_FORMAT_JAVASCRIPT', 'EXTENSIONLESS_FORMAT_WASM'])
  })

  it('binding("os") answers the functions a page can give', () => {
    expect(withModules.out['osBinding']?.value).toEqual({ hostname: 'string', parallelism: 'number', information: 4 })
  })

  it('getBuiltinModule answers the module, from the registry the word brought in', () => {
    expect(withModules.inputs.some((input) => input.endsWith('polyfills/cjs-builtins-all.ts'))).toBe(true)
    expect(withModules.out['getBuiltinModule']).toEqual({ value: 'function' })
  })
})

describe('process lookups in a page bundle whose app imports none of the modules', () => {
  it('loadEnvFile reads the file and parses it, since the word brought fs and util', () => {
    expect(wordsOnly.out['loadEnvFile']).toEqual({ value: 'from the file' })
  })

  it('loadEnvFile still reports a file that is not there as ENOENT', () => {
    expect(wordsOnly.out['missingFile']?.code).toBe('ENOENT')
  })

  it('binding answers util and constants, which the word brought', () => {
    expect(wordsOnly.out['utilBinding']).toEqual({ value: 16 })
    expect(wordsOnly.out['constantsBinding']).toEqual({ value: true })
  })
})
