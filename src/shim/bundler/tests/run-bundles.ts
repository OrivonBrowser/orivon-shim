// Runs bundles the way a page whose build placed a boot runs them: in a fresh Node, a stand-in for the one shared
// runtime is left at the runtime's global (or, for the script that composes the runtime itself, the env a boot
// leaves there), then each bundle is evaluated in order, a classic script as a script and an ES module by
// `import()`. The plugin's tests read back what the bundles left at `globalThis.out`, and what the runtime was asked
// for and given.

import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface Bundle { readonly text: string, readonly format: 'iife' | 'esm' }

/** The boot config the stand-in's env carries: the two paths a bundle's `__dirname` is made from. */
export const APP_PATH = '/orivon/app/.orivon/install/app'
export const MAIN_DIRNAME = `${APP_PATH}/dist`

/**
 * A `RuntimeGlobal` as `seams.ts` types it, as much of it as a bundle reads: `env.config`, and a `runtime` whose
 * `require` answers from a table that `define` fills, and whose `process` answers one object per role. `electron`
 * and its aliases are one object, and `@electron/remote/main` another, of two functions that do nothing, as the
 * runtime defines its own. With `nodeBuiltins`, the table starts with Node's own `fs` and `events`, and its POSIX
 * `path`, for a test with no runtime script to define them: the runtime's `path` is the shim's, which joins with `/`
 * whatever the host, so the host's own `path` (backslashes on Windows) would be the wrong stand-in. `asked` is every
 * specifier `require` was called with, and `defined` every one `define` was.
 */
function runtimeStandIn (nodeBuiltins: boolean): string {
  return `{
    const table = new Map()
    const electron = { app: { name: 'stand-in app' }, ipcRenderer: { send () {} } }
    for (const name of ['electron', 'electron/main', 'electron/renderer', 'electron/common', 'electron/utility', '@electron/remote', '@electron/remote/renderer']) table.set(name, electron)
    table.set('@electron/remote/main', { initialize () {}, enable () {} })
    if (${String(nodeBuiltins)}) for (const [name, module] of [['fs', 'fs'], ['path', 'path/posix'], ['events', 'events']]) table.set(name, nodeRequire('node:' + module))
    const own = Object.assign(Object.create(process), { type: 'renderer' })
    const main = Object.assign(Object.create(own), { type: 'browser', resourcesPath: '/orivon/app/.orivon/install', argv: [process.execPath] })
    const mainConsole = Object.assign(Object.create(console), { whose: 'main' })
    const utility = Object.assign(Object.create(own), { type: 'utility' })
    const asked = []
    const defined = []
    globalThis.__orivonElectron = {
      env: { config: { appPath: ${JSON.stringify(APP_PATH)}, mainDirname: ${JSON.stringify(MAIN_DIRNAME)} } },
      runtime: {
        asked,
        defined,
        // What the runtime script registers for the Node layer (app-paths.ts): the app path.
        parts: { config: { appPath: ${JSON.stringify(APP_PATH)} } },
        require (specifier) {
          asked.push(specifier)
          if (!table.has(specifier)) throw Object.assign(new Error("Cannot find module '" + specifier + "'"), { code: 'MODULE_NOT_FOUND' })
          return table.get(specifier)
        },
        define (specifier, exports) { defined.push(specifier); table.set(specifier, exports) },
        process (role) { return role === 'main' ? main : role === 'process' ? utility : own },
        console (role) { return role === 'main' ? mainConsole : console },
        // Answers what it was asked, so a test reads the folder and the request a bundle's require.resolve passed.
        resolveFrom (folder) { return (request) => 'resolved:' + (folder ?? '(none)') + '|' + request }
      }
    }
  }`
}

/**
 * The members of Node's `process` that a page's `process` does not have, and that the host's has off Windows: its POSIX
 * identity. A page's `process` is the shim's own (`globals.ts`), which has none, so a test that stands the host's
 * `process` in for it removes them, and runs the same on every host (docs/compatibility/table-3a-globals-and-process.md).
 */
export const PAGE_PROCESS_LACKS = ['getegid', 'geteuid', 'getgid', 'getgroups', 'getuid', 'initgroups', 'setegid', 'seteuid', 'setgid', 'setgroups', 'setuid'] as const

/**
 * What a boot leaves before it loads the runtime script: a `RuntimeGlobal` whose `env` is a boot's, over a page that
 * stays held, and whose `runtime` is `null`. The script that composes the runtime writes it there; from then on
 * `asked` is every specifier its `require` was called with, and `defined` every one its `define` was. The realm's
 * `process` is the host's, as a page's is: it reads `'renderer'`, as the identity step leaves it, and has none of
 * `PAGE_PROCESS_LACKS`.
 */
function bootEnv (): string {
  return `{
    const asked = []
    const defined = []
    const never = new Promise(() => {})
    const config = {
      schema: 1, runtime: 'orivon-electron/runtime.js', main: { url: 'orivon-electron/main.js', format: 'iife' }, preload: null,
      pages: [{ path: 'index.html', hidden: false, require: false }], processes: {}, dev: false, files: null,
      identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
      appPath: ${JSON.stringify(APP_PATH)}, mainDirname: ${JSON.stringify(MAIN_DIRNAME)}
    }
    const orivon = { version: 0, app: { manifest: async () => ({ name: 'Env app', version: '1.0.0', capabilities: {} }), grants: async () => [], requestGrant: async () => false, onOpenUrl: () => () => {}, requestSchemeHandler: async () => false, isSchemeHandler: async () => false } }
    const page = { held: true, release () {}, whenDomReady: () => never, whenPainted: () => never, whenLoaded: () => never, paint () {}, showError (error) { throw error } }
    process.type = 'renderer'
    for (const name of ${JSON.stringify(PAGE_PROCESS_LACKS)}) delete process[name]
    let runtime = null
    globalThis.__orivonElectron = {
      env: { orivon, config, global: globalThis, page, task: (run) => { setImmediate(run) }, report: (error) => { throw error } },
      get runtime () { return runtime },
      set runtime (composed) {
        const { require, define } = composed
        composed.require = (specifier) => { asked.push(specifier); return require(specifier) }
        composed.define = (specifier, exports) => { defined.push(specifier); define(specifier, exports) }
        runtime = Object.assign(composed, { asked, defined })
      }
    }
  }`
}

const RUNNER = `
  import { readFileSync } from 'node:fs'
  import { createRequire } from 'node:module'
  import { pathToFileURL } from 'node:url'
  import vm from 'node:vm'
  const { prelude, bundles } = JSON.parse(process.argv[2])
  globalThis.nodeRequire = createRequire(import.meta.url)
  vm.runInThisContext(prelude)
  delete globalThis.nodeRequire
  // The host's own: a bundle may leave the shim's timers on the global, which do not turn a bare Node's loop.
  const nextTask = globalThis.setImmediate
  for (const { file, format } of bundles) {
    if (format === 'esm') await import(pathToFileURL(file).href)
    else vm.runInThisContext(readFileSync(file, 'utf8'), { filename: file })
  }
  // What a bundle started and did not wait for (a dynamic import) has settled by the next task.
  await new Promise((resolve) => { nextTask(resolve) })
  const runtime = globalThis.__orivonElectron?.runtime
  process.stdout.write(JSON.stringify({ out: globalThis.out, asked: runtime?.asked, defined: runtime?.defined }))
`

let runs = 0

export interface Ran {
  /** What the bundles left at `globalThis.out`. */
  readonly out: unknown
  readonly asked: string[] | undefined
  readonly defined: string[] | undefined
  /** Not 0 when a bundle threw as it loaded; `stderr` then says what. */
  readonly status: number | null
  readonly stderr: string
}

/**
 * Evaluates `bundles` in order in one fresh Node and answers what they left and what the runtime was asked for.
 * `runtime` says what stands at the runtime's global before the first bundle: `'with-node-builtins'` and `'empty'`
 * are the stand-in above, with and without Node's `fs`, POSIX `path` and `events` in its table; `'env'` is a boot's env
 * and no runtime, for a first bundle that composes one; `'none'` leaves no global.
 */
export function runBundles (dir: string, bundles: readonly Bundle[], runtime: 'with-node-builtins' | 'empty' | 'env' | 'none' = 'with-node-builtins'): Ran {
  const work = join(dir, `run-${String(runs++)}`)
  mkdirSync(work, { recursive: true })
  writeFileSync(join(work, 'runner.mjs'), RUNNER)
  const files = bundles.map((bundle, at) => {
    const file = join(work, `bundle-${String(at)}.${bundle.format === 'esm' ? 'mjs' : 'js'}`)
    writeFileSync(file, bundle.text)
    return { file, format: bundle.format }
  })
  const prelude = runtime === 'none' ? '' : runtime === 'env' ? bootEnv() : runtimeStandIn(runtime === 'with-node-builtins')
  const ran = spawnSync(process.execPath, [join(work, 'runner.mjs'), JSON.stringify({ prelude, bundles: files })], {
    encoding: 'utf8', cwd: work, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }
  })
  const parsed = ran.status === 0 ? JSON.parse(ran.stdout) as { out: unknown, asked?: string[], defined?: string[] } : { out: undefined }
  return { out: parsed.out, asked: parsed.asked, defined: parsed.defined, status: ran.status, stderr: ran.stderr }
}

/**
 * What Node printed as JSON of a program run from `root`, with that folder read as the app's virtual root. Each string
 * is read before its folder is replaced: JSON writes a Windows path's backslashes doubled.
 */
export function inAppPaths (stdout: string, root: string): unknown {
  const url = pathToFileURL(root).href
  return JSON.parse(stdout, (_key, value: unknown) => {
    if (typeof value !== 'string') return value
    const named = value.replaceAll(url, 'file:///orivon/app')
    return named.includes(root) ? named.replaceAll(root, '/orivon/app').replaceAll('\\', '/') : named
  })
}
