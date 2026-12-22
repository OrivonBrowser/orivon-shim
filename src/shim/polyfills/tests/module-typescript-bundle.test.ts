// `module.stripTypeScriptTypes` in the form an app gets it: bundled by esbuild through the package's own plugin, as a page's
// script. The engine behind it is a 2.6 MB WebAssembly module that its package builds when it is first required, so a bundle
// that only imports `module` must build none, and the first call must build it and answer what Node answers.

import esbuild from 'esbuild'
import { stripTypeScriptTypes as nodeStripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))

interface Consumer { strip: (code: string, options?: object) => string }

/** Bundles a script that exposes `stripTypeScriptTypes` on `globalThis` and runs it, as a `<script>` tag would. */
async function runBundle (source: string): Promise<Consumer> {
  const built = await esbuild.build({
    stdin: { contents: source, resolveDir: REPO_ROOT, sourcefile: 'strip-consumer.cjs', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [shimEsbuildPlugin()],
    logLevel: 'silent'
  })
  const [output] = built.outputFiles
  if (output === undefined) throw new Error('esbuild produced no output for the strip consumer')
  const record = globalThis as unknown as { __STRIP?: Consumer }
  delete record.__STRIP
  // eslint-disable-next-line no-new-func -- runs esbuild's own IIFE output, the same way a <script> tag would.
  new Function(output.text)()
  const consumer = record.__STRIP
  delete record.__STRIP
  if (consumer === undefined) throw new Error('the bundled consumer never exposed its function')
  return consumer
}

/** Counts the WebAssembly modules built while `run` runs. */
async function builtModules<T> (run: () => Promise<T> | T): Promise<{ count: number, result: T }> {
  const original = WebAssembly.Module
  let count = 0
  const counting = new Proxy(original, { construct (target, args, newTarget) { count += 1; return Reflect.construct(target, args, newTarget) as object } })
  Object.defineProperty(WebAssembly, 'Module', { value: counting, configurable: true, writable: true })
  try {
    const result = await run()
    return { count, result }
  } finally {
    Object.defineProperty(WebAssembly, 'Module', { value: original, configurable: true, writable: true })
  }
}

afterEach(() => { vi.restoreAllMocks() })

describe('stripTypeScriptTypes in an esbuild bundle', () => {
  it('builds no WebAssembly module when the bundle starts, and one when the function is first called', async () => {
    vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    const { count: atStart, result: consumer } = await builtModules(() => runBundle(`
      const { stripTypeScriptTypes } = require('module')
      globalThis.__STRIP = { strip: (code, options) => stripTypeScriptTypes(code, options) }
    `))
    expect(atStart).toBe(0)

    const first = await builtModules(() => consumer.strip('const a: number = 1'))
    expect(first.count).toBeGreaterThan(0)
    expect(first.result).toBe(nodeStripTypeScriptTypes('const a: number = 1'))

    const second = await builtModules(() => consumer.strip('interface A { b: string }\nlet c: A = { b: "x" }', { mode: 'strip' }))
    expect(second.count).toBe(0)
    expect(second.result).toBe(nodeStripTypeScriptTypes('interface A { b: string }\nlet c: A = { b: "x" }', { mode: 'strip' }))
  }, 120_000)

  it('answers Node\'s error for syntax it cannot strip, from the bundled engine too', async () => {
    vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    const consumer = await runBundle(`
      const { stripTypeScriptTypes } = require('module')
      globalThis.__STRIP = { strip: (code, options) => stripTypeScriptTypes(code, options) }
    `)
    const outcome = (run: () => unknown): unknown => {
      try { return run() } catch (error) { const { name, code, message } = error as { name: string, code?: string, message: string }; return { name, code, message } }
    }
    const code = 'enum E { A }'
    expect(outcome(() => consumer.strip(code))).toEqual(outcome(() => nodeStripTypeScriptTypes(code)))
    expect(outcome(() => consumer.strip(code))).toMatchObject({ code: 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX' })
  }, 120_000)
})
