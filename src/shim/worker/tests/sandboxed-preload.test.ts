// host.ts is bundled straight into a sandboxed Electron preload (README.md, What it depends on), whose build resolves a
// shim file's bare Node specifier through the shim's own alias table, and a package's too except for the three builtins
// the sandbox's `require` answers. That build also defines `process.env`, `global.process.env` and
// `globalThis.process.env` (electron-vite's preload preset), and a define matches an optional chain and drops its `?.`.
// The loader runs the bundle as the body of a function given `require`, `process` and the rest, with no global
// `process`. This builds host.ts that way and loads it so, and scans the shim for the chain the define rewrites.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import esbuild, { type Plugin } from 'esbuild'
import { expect, it } from 'vitest'
import { buildAliasEntries } from '../../module-map.js'
import { isShimSource } from '../../is-shim-source.js'

// test:changed reads src/shim/ src/contracts/

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const SHIM_DIR = fileURLToPath(new URL('../../', import.meta.url))
const ENTRY = fileURLToPath(new URL('../host.ts', import.meta.url))
const SANDBOX_REQUIRE = new Set(['events', 'timers', 'url'])
const PRELOAD_DEFINE = { 'process.env': 'process.env', 'global.process.env': 'global.process.env', 'globalThis.process.env': 'globalThis.process.env' }

const bare = (specifier: string): string => specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier

/** The preload build's resolution: a shim file's bare Node specifier, or a package's but for the sandbox's own three, goes to the shim's row; other builtins stay outside. */
function preloadResolution (): Plugin {
  const targets = new Map(buildAliasEntries().map((entry) => [entry.specifier, entry]))
  return {
    name: 'sandboxed-preload-resolution',
    setup (build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === 'entry-point' || args.pluginData === 'inner') return undefined
        const entry = targets.get(bare(args.path))
        const fromShim = isShimSource(REPO_ROOT, args.importer)
        const fromPackage = args.importer.replace(/\\/g, '/').includes('/node_modules/')
        if (entry !== undefined && !(entry.prefixOnly === true && !args.path.startsWith('node:')) && (fromShim || (fromPackage && !SANDBOX_REQUIRE.has(bare(args.path))))) {
          if (entry.kind === 'local') return { path: resolve(SHIM_DIR, entry.implementation.replace(/\.js$/, '.ts')) }
          const found = await build.resolve(entry.implementation, { resolveDir: SHIM_DIR, kind: args.kind, pluginData: 'inner' })
          return found.errors.length === 0 ? { path: found.path } : undefined
        }
        if (args.path === 'electron' || isBuiltin(args.path)) return { path: args.path, external: true }
        return undefined
      })
    }
  }
}

it('host.ts bundled as a sandboxed preload loads with no global process, and answers createChildHost', async () => {
  const built = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    write: false,
    platform: 'browser',
    mainFields: ['browser', 'module', 'main'],
    format: 'cjs',
    target: 'es2022',
    define: PRELOAD_DEFINE,
    plugins: [preloadResolution()],
    logLevel: 'silent'
  })
  const code = built.outputFiles[0]?.text ?? ''
  const nodeRequire = createRequire(import.meta.url)
  const sandboxRequire = (id: string): unknown => {
    if (SANDBOX_REQUIRE.has(bare(id))) return nodeRequire(bare(id))
    throw new Error(`a sandboxed preload cannot require ${id}`)
  }
  const sandboxProcess = { env: {}, platform: 'linux', arch: 'x64', argv: [], pid: 1, versions: {}, type: 'renderer', sandboxed: true }
  const context = vm.createContext({
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone, atob, btoa, performance, WebAssembly,
    TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, AbortSignal, Event, EventTarget, MessageChannel, MessagePort, Blob,
    crypto: globalThis.crypto
  })
  const body = vm.runInContext(`(function (require, process, Buffer, global, setImmediate, clearImmediate, exports, module) {\n${code}\n})`, context, { filename: 'child-host-preload.js' }) as (...args: unknown[]) => void
  const module = { exports: {} as Record<string, unknown> }
  body(sandboxRequire, sandboxProcess, undefined, context, setImmediate, clearImmediate, module.exports, module)
  expect(vm.runInContext('typeof globalThis.process', context)).toBe('undefined')
  expect(typeof module.exports['createChildHost']).toBe('function')
})

/** Every source file of the shim that runs in an app: no tests, no build-time bundler. */
function appSources (dir: string): string[] {
  const files: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== 'tests' && name !== 'node_modules') files.push(...appSources(path))
    } else if (name.endsWith('.ts') && isShimSource(REPO_ROOT, path, ['src/shim/', 'src/shim-electron/'])) {
      files.push(path)
    }
  }
  return files
}

it('no shim source reads process.env through a global as one optional chain, which a preload build\'s define turns into a plain read', () => {
  const chain = /\b(?:globalThis|global)\s*(?:\)\s*)?\.\s*process\s*\?\.\s*env\b|\(\s*globalThis\s+as\b[^)]*\)\s*\.\s*process\s*\?\.\s*env\b/
  const found = [...appSources(SHIM_DIR), ...appSources(fileURLToPath(new URL('../../../shim-electron/', import.meta.url)))]
    .flatMap((file) => readFileSync(file, 'utf8').split('\n').flatMap((line, index) => chain.test(line) ? [`${file.slice(REPO_ROOT.length)}:${index + 1}`] : []))
  expect(found).toEqual([])
})
