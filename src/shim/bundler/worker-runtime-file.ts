// The plugin's `workerRuntime: 'file'`: `worker/launch.ts` and `launch-wasix.ts`, which hold the Worker runtimes packed, are
// `worker/launch-file.ts` in the bundle, the scripts are written beside each output that holds it, and the build
// says so where the manifest does not list them. Like the plugin, erasable TypeScript with `node:` imports only.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import type { PluginBuild } from 'esbuild'
import { listed } from './sync-agent.ts'

export const WORKER_FILES = [
  { name: 'orivon-shim-worker.js', from: ['runtime.generated.json'] },
  { name: 'orivon-shim-worker-wasix.js', from: ['runtime-wasix.generated.json'] },
  // The window part before the kernel's script, for a program started with sockets, input devices or files fetched when opened.
  { name: 'orivon-shim-worker-wasix-window.js', from: ['runtime-wasix-window.generated.json', 'runtime-wasix.generated.json'] }
] as const

const HERE = fileURLToPath(new URL('.', import.meta.url))
const WORKER_DIR = fileURLToPath(new URL('../worker/', import.meta.url))
const LAUNCH_FILE = join(WORKER_DIR, 'launch-file.ts')
const LAUNCHERS = ['launch.js', 'launch-wasix.js'].map((name) => join(WORKER_DIR, name))
const NAMES = 'orivon-shim-worker-files'

/** `from` is the name of a child's bundle below the output, and empty for the build the caller asked for, which writes the files. */
export function registerWorkerRuntimeFile (build: PluginBuild, from: string, used: { found: boolean }): void {
  const esm = (build.initialOptions.format ?? (build.initialOptions.platform === 'node' ? 'cjs' : 'iife')) === 'esm'
  build.initialOptions.inject = [...build.initialOptions.inject ?? [], join(HERE, esm ? 'bundle-url-module.ts' : 'bundle-url-classic.ts')]
  build.onResolve({ filter: /(^|\/)(worker\/)?launch(-wasix)?\.js$/ }, (args) => LAUNCHERS.includes(resolve(args.resolveDir, args.path)) ? { path: LAUNCH_FILE } : undefined)
  build.onResolve({ filter: new RegExp(`^${NAMES}$`) }, () => ({ path: NAMES, namespace: NAMES }))
  build.onLoad({ filter: /.*/, namespace: NAMES }, () => {
    used.found = true
    const address = (name: string): string => {
      const path = posix.relative(posix.dirname(from === '' ? 'bundle' : from), name)
      return JSON.stringify(path.startsWith('.') ? path : `./${path}`)
    }
    const [full, wasix, windowed] = WORKER_FILES
    return { contents: `export const RUNTIME_FILE = ${address(full.name)}\nexport const WASIX_RUNTIME_FILE = ${address(wasix.name)}\nexport const WASIX_WINDOW_RUNTIME_FILE = ${address(windowed.name)}\n`, loader: 'js' }
  })
  if (from !== '') return
  build.onEnd((result) => {
    const { outdir, outfile, write, absWorkingDir } = build.initialOptions
    const target = outdir ?? (outfile === undefined ? undefined : dirname(outfile))
    if (!used.found || target === undefined || result.errors.length > 0) return
    const root = absWorkingDir ?? process.cwd()
    // Beside each output that holds the launcher, where the address it reads is from: a chunk may lie in a folder of its
    // own. A child's bundle names the folder of the output itself.
    const folders = new Set(Object.entries(result.metafile?.outputs ?? {})
      .filter(([, output]) => Object.keys(output.inputs).some((input) => resolve(root, input) === LAUNCH_FILE))
      .map(([path]) => dirname(resolve(root, path))))
    if (folders.size === 0) folders.add(resolve(root, target))
    for (const folder of folders) {
      for (const { name, from: source } of WORKER_FILES) {
        const path = join(folder, name)
        // With `write: false` the caller places the files, told of each by its warning.
        if (write !== false) {
          mkdirSync(folder, { recursive: true })
          writeFileSync(path, Buffer.concat(source.map((file) => {
            const { packed } = JSON.parse(readFileSync(join(WORKER_DIR, file), 'utf8')) as { packed: string }
            return inflateRawSync(Buffer.from(packed, 'base64'))
          })))
        }
        const unlisted = !listed(folder, name)
        if (!unlisted && write !== false) continue
        const add = `add "${name}" to "assets" in the app's .well-known/orivon.json`
        const todo = write !== false ? `${add}, and serve it beside the bundle` : `this build wrote nothing, so place the file at ${path}${unlisted ? ` and ${add}` : ''}`
        result.warnings.push({ id: 'orivon-shim-worker-runtime', pluginName: 'orivon-shim', location: null, notes: [], detail: undefined, text: `This program may start a child, whose Worker loads ${name}: ${todo}.` })
      }
    }
  })
}
