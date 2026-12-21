// The names of what `vm` exports, in a bundle built through the plugin: esbuild renames a binding that collides with
// another module's (`Script2`, `createContext2`), so each export carries its name as a string.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import nodeVm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import * as shimVm from '../vm.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonVmNamesUnderTest'
/** Where the bundle reads the export names to look up: handed over as data, never written into its source. */
const NAMES = '__orivonVmNamesToRead'

/** The functions and the class `vm` exports. */
const EXPORTS = ['Script', 'compileFunction', 'createContext', 'createScript', 'isContext', 'measureMemory', 'runInContext', 'runInNewContext', 'runInThisContext'] as const

/** An app module whose own top-level names are the ones `vm` exports, so a bundle of both has to rename one set. */
const APP = [
  ...EXPORTS.map((name) => (name === 'Script' ? 'export class Script {}' : `export function ${name} () { return 'app' }`)),
  "export const constants = { app: true }"
].join('\n')

interface Reached {
  readonly byDefault: Record<string, string>
  readonly namespace: Record<string, string>
  readonly app: Record<string, string>
}

/** `vm` as a page bundle gets it, beside the app's colliding names, with the name each export reads. */
async function bundledNames (minify: boolean): Promise<Reached> {
  const entry = [
    "import * as app from './app.js'",
    "import vm from 'vm'",
    "import * as vmNamespace from 'vm'",
    'const read = (object) => Object.fromEntries(globalThis.__orivonVmNamesToRead.map((key) => [key, object[key].name]))',
    `globalThis.${RESULT} = { byDefault: read(vm), namespace: read(vmNamespace), app: read(app) }`
  ].join('\n')
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, sourcefile: 'vm-names-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    minify,
    plugins: [orivonShimPlugin(), {
      name: 'app-module',
      setup (build) {
        build.onResolve({ filter: /^\.\/app\.js$/ }, () => ({ path: 'app.js', namespace: 'app-module' }))
        build.onLoad({ filter: /.*/, namespace: 'app-module' }, () => ({ contents: APP, loader: 'js', resolveDir: REPO_ROOT }))
      }
    }],
    logLevel: 'silent'
  })
  const holder = globalThis as unknown as Record<string, unknown>
  holder[NAMES] = [...EXPORTS]
  try {
    new Function(built.outputFiles[0]?.text ?? '')() // eslint-disable-line no-new-func, @typescript-eslint/no-implied-eval
    return holder[RESULT] as Reached
  } finally {
    delete holder[RESULT]
    delete holder[NAMES]
  }
}

describe('the names of vm\'s exports', () => {
  const expected = Object.fromEntries(EXPORTS.map((name) => [name, (nodeVm as unknown as Record<string, { name: string }>)[name]?.name]))

  it('are Node\'s', () => {
    expect(expected).toEqual(Object.fromEntries(EXPORTS.map((name) => [name, name])))
    for (const name of EXPORTS) expect((shimVm as unknown as Record<string, { name: string }>)[name]?.name, name).toBe(expected[name])
  })

  for (const minify of [false, true]) {
    it(`survive a ${minify ? 'minified' : 'plain'} bundle with an app module that has the same names`, async () => {
      const reached = await bundledNames(minify)
      expect(reached.byDefault).toEqual(expected)
      expect(reached.namespace).toEqual(expected)
      // The app's module comes first, so it keeps the plain names and vm's would be renamed without the pins.
      if (!minify) expect(reached.app).toEqual(expected)
    })
  }
})
