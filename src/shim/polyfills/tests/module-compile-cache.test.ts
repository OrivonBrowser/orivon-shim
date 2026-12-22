// `module.enableCompileCache`, `getCompileCacheDir`, `flushCompileCache` and `module.constants`, against Node's own. A page
// keeps no compile cache, so Node runs with `NODE_DISABLE_COMPILE_CACHE=1`, the one state where it answers the same.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { constants, enableCompileCache, flushCompileCache, getCompileCacheDir } from '../module-compile-cache.js'

const { run, constantsOf } = createRequire(import.meta.url)('./module-compile-cache-cases.cjs') as {
  run: (target: object) => Record<string, Outcome & { keys?: string[], own?: string[], enumerableCode?: boolean | undefined }>
  constantsOf: (constants: object) => unknown
}
const NODE_SIDE = fileURLToPath(new URL('./module-compile-cache-node.cjs', import.meta.url))

type Outcome = { returned: unknown } | { threw: unknown[] }

/** What Node's own `module` answers (module-compile-cache-node.cjs), in a child process with the cache switched off. */
function node (): { calls: ReturnType<typeof run>, constants: unknown, functions: unknown } {
  const out = execFileSync(process.execPath, [NODE_SIDE], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_DISABLE_COMPILE_CACHE: '1' } })
  return JSON.parse(out) as ReturnType<typeof node>
}

describe('the compile cache of module', () => {
  const nodeAnswers = node()

  it('checks its arguments and answers the shape of Node\'s, with the cache off', () => {
    const shim = JSON.parse(JSON.stringify(run({ enableCompileCache, getCompileCacheDir, flushCompileCache }))) as ReturnType<typeof run>
    for (const code of Object.keys(nodeAnswers.calls)) {
      const want = nodeAnswers.calls[code]
      const got = shim[code]
      if (code.startsWith('enableCompileCache') && want !== undefined && 'returned' in want && typeof want.returned === 'object') {
        // The status and the shape are Node's; the sentence is this build's own, as no environment variable switches the cache off here.
        expect(got, code).toMatchObject({ returned: { status: 3 }, keys: ['status', 'message'] })
        expect(want, code).toMatchObject({ returned: { status: 3 }, keys: ['status', 'message'] })
      } else {
        expect(got, code).toStrictEqual(want)
      }
    }
  })

  it('names the cache as off, in a sentence of its own', () => {
    expect(enableCompileCache()).toStrictEqual({ status: 3, message: 'A page keeps no compile cache' })
    expect(getCompileCacheDir()).toBeUndefined()
    expect(flushCompileCache()).toBeUndefined()
  })

  it('has the names and lengths of Node\'s functions', () => {
    expect([enableCompileCache, getCompileCacheDir, flushCompileCache].map((fn) => [fn.name, fn.length])).toStrictEqual((nodeAnswers.functions as string[][]).map(([, name, length]) => [name, length]))
  })

  it('has Node\'s constants: frozen, no prototype, FAILED 0 to DISABLED 3, in that order', () => {
    const want = nodeAnswers.constants as { value: unknown, proto: unknown[], frozen: boolean[], keys: string[][], descriptors: unknown[] }
    const got = constantsOf(constants)
    const normalised = JSON.parse(JSON.stringify(got)) as typeof want
    expect(normalised).toStrictEqual(want)
    expect({ ...constants.compileCacheStatus }).toStrictEqual({ FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 })
    expect(() => { 'use strict'; (constants.compileCacheStatus as { FAILED: number }).FAILED = 9 }).toThrow(TypeError)
  })
})
