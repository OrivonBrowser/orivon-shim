// Runs bundles the way a page whose build placed a boot runs them: in a fresh Node, a stand-in for the one shared
// runtime is left at the runtime's global, then each bundle is evaluated in order, a classic script as a script and
// an ES module by `import()`. The plugin's tests read back what the bundles left at `globalThis.out`, and what the
// stand-in was asked for and given.

import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Bundle { readonly text: string, readonly format: 'iife' | 'esm' }

/** The boot config the stand-in's env carries: the two paths a bundle's `__dirname` is made from. */
export const APP_PATH = '/orivon/app/.orivon/install/app'
export const MAIN_DIRNAME = `${APP_PATH}/dist`

/**
 * A `RuntimeGlobal` as `seams.ts` types it, as much of it as a bundle reads: `env.config`, and a `runtime` whose
 * `require` answers from a table that `define` fills, and whose `process` answers one object per role. `electron`
 * and its aliases are one object, and `@electron/remote/main` another, of two functions that do nothing, as the
 * runtime defines its own. With `nodeBuiltins`, the table starts with Node's own `fs`, `path` and `events`,
 * for a test with no runtime script to define them. `asked` is every specifier `require` was called with, and
 * `defined` every one `define` was.
 */
function runtimeStandIn (nodeBuiltins: boolean): string {
  return `{
    const table = new Map()
    const electron = { app: { name: 'stand-in app' }, ipcRenderer: { send () {} } }
    for (const name of ['electron', 'electron/main', 'electron/renderer', 'electron/common', 'electron/utility', '@electron/remote', '@electron/remote/renderer']) table.set(name, electron)
    table.set('@electron/remote/main', { initialize () {}, enable () {} })
    if (${String(nodeBuiltins)}) for (const name of ['fs', 'path', 'events']) table.set(name, nodeRequire('node:' + name))
    const own = Object.assign(Object.create(process), { type: 'renderer' })
    const main = Object.assign(Object.create(own), { type: 'browser', resourcesPath: '/orivon/app/.orivon/install', argv: [process.execPath] })
    const utility = Object.assign(Object.create(own), { type: 'utility' })
    const asked = []
    const defined = []
    globalThis.__orivonElectron = {
      env: { config: { appPath: ${JSON.stringify(APP_PATH)}, mainDirname: ${JSON.stringify(MAIN_DIRNAME)} } },
      runtime: {
        asked,
        defined,
        require (specifier) {
          asked.push(specifier)
          if (!table.has(specifier)) throw Object.assign(new Error("Cannot find module '" + specifier + "'"), { code: 'MODULE_NOT_FOUND' })
          return table.get(specifier)
        },
        define (specifier, exports) { defined.push(specifier); table.set(specifier, exports) },
        process (role) { return role === 'main' ? main : role === 'process' ? utility : own }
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
  for (const { file, format } of bundles) {
    if (format === 'esm') await import(pathToFileURL(file).href)
    else vm.runInThisContext(readFileSync(file, 'utf8'), { filename: file })
  }
  // What a bundle started and did not wait for (a dynamic import) has settled by the next task.
  await new Promise((resolve) => { setImmediate(resolve) })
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
 * are the stand-in above, with and without Node's `fs`, `path` and `events` in its table; `'none'` leaves no global.
 */
export function runBundles (dir: string, bundles: readonly Bundle[], runtime: 'with-node-builtins' | 'empty' | 'none' = 'with-node-builtins'): Ran {
  const work = join(dir, `run-${String(runs++)}`)
  mkdirSync(work, { recursive: true })
  writeFileSync(join(work, 'runner.mjs'), RUNNER)
  const files = bundles.map((bundle, at) => {
    const file = join(work, `bundle-${String(at)}.${bundle.format === 'esm' ? 'mjs' : 'js'}`)
    writeFileSync(file, bundle.text)
    return { file, format: bundle.format }
  })
  const prelude = runtime === 'none' ? '' : runtimeStandIn(runtime === 'with-node-builtins')
  const ran = spawnSync(process.execPath, [join(work, 'runner.mjs'), JSON.stringify({ prelude, bundles: files })], {
    encoding: 'utf8', cwd: work, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }
  })
  const parsed = ran.status === 0 ? JSON.parse(ran.stdout) as { out: unknown, asked?: string[], defined?: string[] } : { out: undefined }
  return { out: parsed.out, asked: parsed.asked, defined: parsed.defined, status: ran.status, stderr: ran.stderr }
}
