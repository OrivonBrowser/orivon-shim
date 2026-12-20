// A served Content-Security-Policy without 'unsafe-eval' refuses the evaluation of a file's text with an EvalError, which the
// loader turns into a named refusal that says so. The refusal is simulated on `vm.runInThisContext`, which evaluates the text
// (a file of its own: the mock covers the whole file).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { OrivonShimError } from '../../errors.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { Module } from '../module-class.js'
import { createRequire } from '../module.js'

vi.mock('../vm.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../vm.js')>()),
  runInThisContext: () => { throw new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source") }
}))

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

beforeEach(() => {
  ;(globalThis as GlobalWithOrivon).orivon = {
    fs: {
      readFileSync: (path: string) => {
        if (path !== 'e.js') throw Object.assign(new Error('ENOENT'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
        return new TextEncoder().encode('module.exports = 1')
      }
    }
  } as unknown as Orivon
  for (const key of Object.keys(Module._cache)) delete Module._cache[key]
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
})

describe('cjs-loader under a Content-Security-Policy that refuses eval', () => {
  it('names the CSP when eval is refused', () => {
    const require = createRequire(`${VIRTUAL_ROOT}/main.js`)
    expect(() => require('./e')).toThrow(/unsafe-eval/)
    expect(() => require('./e')).toThrow(OrivonShimError)
    expect(() => require('./e')).toThrow(`require('${VIRTUAL_ROOT}/e.js')`)
  })
})
