import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Alias } from 'vite'
import { defineConfig } from 'vitest/config'
import { aliasPattern, buildAliasEntries } from './src/shim/module-map.js'
import { isShimSource } from './src/shim/is-shim-source.js'
import { leftOut } from './src/shim/tests/support/linux-reference.js'

const root = dirname(fileURLToPath(import.meta.url))
const SHIM_SOURCE_DIRS = ['src/shim/', 'src/shim-electron/']

/** A shim module itself, never a test or its support files: those drive real `node:*` servers and disks. */
function isShimImporter (importer: string | undefined): boolean {
  return isShimSource(root, importer, SHIM_SOURCE_DIRS)
}

/**
 * A shim module's own `stream`/`buffer`/`events`/... import resolves to what a page build aliases it to
 * (src/shim/module-map.ts), not to Node's builtin; every other importer keeps Node's. Without it a shim test
 * runs against `node:stream`, whose errors and defaults the page's `stream` words differently in places, and a bug the page would hit
 * passes here.
 *
 * An alias with a `customResolver`, not a plugin `resolveId`: Vitest settles a bare builtin before plugin
 * hooks run, and only the alias stage sees it.
 */
function shimModuleAliases (): Alias[] {
  return buildAliasEntries().map(({ specifier, kind, implementation, prefixOnly }) => {
    const target = kind === 'package' ? implementation : resolve(root, 'src/shim', implementation)
    return {
      find: aliasPattern(specifier, prefixOnly),
      replacement: '$&',
      async customResolver (_source, importer, options) {
        if (!isShimImporter(importer)) return null
        const { importerAttributes, ...rest } = options
        return await this.resolve(target, importer, { ...rest, ...(importerAttributes === undefined ? {} : { importerAttributes }), skipSelf: true })
      }
    }
  })
}

/** The engine's browser build, as a bundled app gets it: the package's `node` condition would hand the tests a build no app ships. */
function sqliteEngineAlias (): Alias {
  return { find: /^@sqlite\.org\/sqlite-wasm$/, replacement: resolve(root, 'node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs') }
}

// Node, not a DOM: the unit suite tests functions and needs no browser.
export default defineConfig({
  resolve: { alias: [...shimModuleAliases(), sqliteEngineAlias()] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    // A file marked as comparing with Linux's own Node, shell or disk runs on Linux only (support/linux-reference.ts).
    exclude: ['node_modules', 'out', 'dist', ...leftOut(root, process.platform)],
    // The page the tests stand in for runs on Linux, whatever runs them.
    setupFiles: [resolve(root, 'src/shim/tests/support/page-host.ts')],
    // V8's first compiler, in Node 24 before 24.22, leaves a register its garbage collector then reads as a pointer: a worker
    // dies now and then (nodejs/node#62393). Without that compiler the entry that does so is never called.
    execArgv: ['--no-sparkplug'],
    // Many tests build whole bundles or start processes, which takes a slow or busy machine far past the default 5 s.
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
})
