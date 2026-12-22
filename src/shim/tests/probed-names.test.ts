// The lookups a program makes on any object (`JSON.stringify` asks `toJSON`, `await` asks `then`, and so on) answer
// nothing on every module the shim puts its refusing proxy around, as on Node's, and serialising a module is no
// refusal. Held on each module of the alias map, on the bare Electron stand-in, and in a bundle built for a page.

import * as esbuild from 'esbuild'
import { describe, expect, it } from 'vitest'
import { refusingProxy, unimplementedMember } from '../../shim-electron/unimplemented.js'
import { SHIM_MODULE_MAP } from '../module-map.js'
import { shimEsbuildPlugin } from './support/shim-esbuild-plugin.js'

const PROBES = ['__esModule', 'then', 'toJSON', 'inspect', 'constructor', '$$typeof', 'asymmetricMatch', 'nodeType']
const SYMBOLS = [Symbol.toPrimitive, Symbol.toStringTag, Symbol.for('nodejs.util.inspect.custom')]

/** The names a module answers with a stand-in of its own although it has no such member. */
function answered (module: object): string[] {
  const missing = PROBES.filter((name) => !(name in module) && (module as Record<string, unknown>)[name] !== undefined)
  const symbols = SYMBOLS.filter((symbol) => !(symbol in module) && (module as Record<symbol, unknown>)[symbol] !== undefined)
  return [...missing, ...symbols.map(String)]
}

/** What `JSON.stringify` throws, when it is the shim refusing: a module of Node's that holds a cycle throws the engine's own. */
function refusal (module: object): string | undefined {
  try { JSON.stringify(module); return undefined } catch (error) { return (error as Error).name === 'OrivonShimError' ? (error as Error).message : undefined }
}

const LOCAL = SHIM_MODULE_MAP.filter((entry) => entry.status === 'ready' && entry.kind === 'local' && !entry.specifier.startsWith('@') && !entry.specifier.startsWith('electron'))

describe('the lookups made on any object', () => {
  it('answer nothing on the proxy itself, while another missing name still refuses by name', () => {
    for (const module of [refusingProxy({}, (prop) => new Error(prop), 'any'), unimplementedMember('shell')]) {
      expect(answered(module)).toEqual([])
      expect(JSON.stringify(module)).toBe('{}')
      expect(typeof (module as Record<string, unknown>)['somethingElse']).toBe('function')
    }
  })

  it.each(LOCAL.map((entry) => [entry.specifier, entry.implementation ?? ''] as const))('answer nothing on %s', async (_specifier, implementation) => {
    const loaded = await import(/* @vite-ignore */ implementation.replace(/^\.\//, '../')) as { default?: unknown }
    const module = loaded.default
    if (module === null || (typeof module !== 'object' && typeof module !== 'function')) return
    expect(answered(module)).toEqual([])
    expect(refusal(module)).toBeUndefined()
  }, 60_000)

  it('answer nothing in a bundle, where every module is required by name', async () => {
    const names = LOCAL.map((entry) => entry.specifier)
    const contents = `const modules = { ${names.map((name) => `${JSON.stringify(name)}: () => require(${JSON.stringify(`node:${name}`)})`).join(', ')} }\nglobalThis.__probed = modules`
    const built = await esbuild.build({
      stdin: { contents, resolveDir: process.cwd(), sourcefile: 'probed-names.js', loader: 'js' },
      bundle: true,
      platform: 'browser',
      format: 'iife',
      write: false,
      plugins: [shimEsbuildPlugin()],
      logLevel: 'silent'
    })
    // eslint-disable-next-line no-new-func -- runs esbuild's own IIFE output, the same way a <script> tag would.
    new Function(built.outputFiles[0]!.text)()
    const modules = (globalThis as unknown as { __probed: Record<string, () => unknown> }).__probed
    const wrong: unknown[] = []
    for (const [name, load] of Object.entries(modules)) {
      const module = load()
      if (module === null || (typeof module !== 'object' && typeof module !== 'function')) continue
      const found = answered(module)
      const thrown = refusal(module)
      if (found.length > 0 || thrown !== undefined) wrong.push({ name, found, thrown })
    }
    expect(wrong).toEqual([])
  }, 120_000)
})
