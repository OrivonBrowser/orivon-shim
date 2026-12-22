// `module.enableCompileCache`, `getCompileCacheDir`, `flushCompileCache` and `module.constants`, against Node's own. A page
// keeps no compile cache, so Node runs with `NODE_DISABLE_COMPILE_CACHE=1`, the one state where it answers the same.

import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { constants, enableCompileCache, flushCompileCache, getCompileCacheDir } from '../module-compile-cache.js'

/** Calls on `module`, each given as the code that makes it. */
const CALLS = [
  'enableCompileCache()', 'enableCompileCache(undefined)', "enableCompileCache('/tmp/somewhere')", "enableCompileCache('')", 'enableCompileCache(1)', 'enableCompileCache(null)',
  'enableCompileCache({})', 'enableCompileCache(true)', "enableCompileCache(new String('x'))", "enableCompileCache(Symbol('x'))", 'enableCompileCache(undefined, 5)',
  'getCompileCacheDir()', 'getCompileCacheDir(5)',
  'flushCompileCache()', 'flushCompileCache(true)', 'flushCompileCache(false)', 'flushCompileCache(undefined)', 'flushCompileCache(null)', 'flushCompileCache(0)',
  'flushCompileCache(1)', "flushCompileCache('x')", 'flushCompileCache({})', 'flushCompileCache(true, 5)'
]

type Outcome = { returned: unknown } | { threw: unknown[] }

function run (target: Record<string, unknown>): Record<string, Outcome & { keys?: string[], own?: string[], enumerableCode?: boolean | undefined }> {
  const out: Record<string, Outcome & { keys?: string[], own?: string[], enumerableCode?: boolean | undefined }> = {}
  for (const code of CALLS) {
    try {
      const value = new Function('m', `const { enableCompileCache, getCompileCacheDir, flushCompileCache } = m; return ${code}`)(target) as unknown
      out[code] = { returned: value === undefined ? 'undefined' : value }
      if (typeof value === 'object' && value !== null) out[code].keys = Object.keys(value)
    } catch (error) {
      const thrown = error as Error & { code?: string }
      out[code] = { threw: [thrown.name, thrown.code, thrown.message, String(thrown)], own: Object.getOwnPropertyNames(thrown), enumerableCode: Object.getOwnPropertyDescriptor(thrown, 'code')?.enumerable }
    }
  }
  return out
}

function node (): { calls: ReturnType<typeof run>, constants: unknown, functions: unknown } {
  const child = `
    const m = require('module')
    const run = ${run.toString().replace(/: Record<string, unknown>/g, '').replace(/: Record<string, Outcome[^>]*>/g, '').replace(/const out[^=]*=/, 'const out =').replace(/\(target[^)]*\)/, '(target)')}
    const CALLS = ${JSON.stringify(CALLS)}
    const status = m.constants.compileCacheStatus
    const descriptor = (o) => Object.fromEntries(Reflect.ownKeys(o).map((k) => [String(k), Object.getOwnPropertyDescriptor(o, k)]))
    console.log(JSON.stringify({
      calls: run(m),
      constants: { value: m.constants, proto: [Object.getPrototypeOf(m.constants), Object.getPrototypeOf(status)], frozen: [Object.isFrozen(m.constants), Object.isFrozen(status)], keys: [Reflect.ownKeys(m.constants), Reflect.ownKeys(status)], descriptors: [descriptor(m.constants), descriptor(status)] },
      functions: ['enableCompileCache', 'getCompileCacheDir', 'flushCompileCache'].map((n) => [n, m[n].name, m[n].length])
    }))
  `
  const out = execFileSync(process.execPath, ['-e', child], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_DISABLE_COMPILE_CACHE: '1' } })
  return JSON.parse(out) as ReturnType<typeof node>
}

describe('the compile cache of module', () => {
  const nodeAnswers = node()

  it('checks its arguments and answers the shape of Node\'s, with the cache off', () => {
    const shim = JSON.parse(JSON.stringify(run({ enableCompileCache, getCompileCacheDir, flushCompileCache }))) as ReturnType<typeof run>
    for (const code of CALLS) {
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
    const descriptor = (target: object): Record<string, PropertyDescriptor | undefined> => Object.fromEntries(Reflect.ownKeys(target).map((key) => [String(key), Object.getOwnPropertyDescriptor(target, key)]))
    const got = {
      value: constants,
      proto: [Object.getPrototypeOf(constants), Object.getPrototypeOf(constants.compileCacheStatus)],
      frozen: [Object.isFrozen(constants), Object.isFrozen(constants.compileCacheStatus)],
      keys: [Reflect.ownKeys(constants), Reflect.ownKeys(constants.compileCacheStatus)],
      descriptors: [descriptor(constants), descriptor(constants.compileCacheStatus)]
    }
    const normalised = JSON.parse(JSON.stringify(got)) as typeof want
    expect(normalised).toStrictEqual(want)
    expect({ ...constants.compileCacheStatus }).toStrictEqual({ FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 })
    expect(() => { 'use strict'; (constants.compileCacheStatus as { FAILED: number }).FAILED = 9 }).toThrow(TypeError)
  })
})
