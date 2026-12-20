// Resolution of `require`'s requests: the same folder tree is written to a real temporary folder, where Node's
// `Module._resolveFilename` answers every lookup of module-resolve-fixture.ts, and into the app's own fs, where the shim's
// resolution answers it; each answer, each error (its class, code, message, stack of requirers and path fields) and each
// warning must be equal, with the tree's root written as `<root>`. `Module._pathCache` is compared after the run.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isBuiltinRequest } from '../module-resolve-statics.js'
import { RESOLVE_CASES } from './module-resolve-fixture.js'
import { labelOf, Sides } from './module-resolve-harness.js'

describe.skipIf(process.platform === 'win32')('resolution against Node 24', () => {
  const sides = new Sides()
  beforeAll(() => { sides.open() })
  afterAll(() => { sides.close() })

  it.each(RESOLVE_CASES.map((lookup) => [labelOf(lookup), lookup] as const))('%s', (_label, lookup) => {
    const expected = sides.onNode(lookup)
    const actual = sides.onShim(lookup)
    expect(actual).toEqual(expected)
  })

  it('keeps the same entries in Module._pathCache, in the same order, as an object with no prototype', () => {
    expect(sides.cacheEntries('shim')).toEqual(sides.cacheEntries('node'))
    expect(sides.cacheEntries('node').length).toBeGreaterThan(30)
    expect(Object.getPrototypeOf((sides.shimModule as unknown as { _pathCache: object })._pathCache)).toBe(null)
  })
})

describe('the builtin test of the shim', () => {
  it('names a module the package maps, bare or with node:, and leaves the scheme-only ones to node:', () => {
    expect(isBuiltinRequest('fs')).toBe(true)
    expect(isBuiltinRequest('node:fs')).toBe(true)
    expect(isBuiltinRequest('fs/promises')).toBe(true)
    expect(isBuiltinRequest('node:sqlite')).toBe(true)
    expect(isBuiltinRequest('sqlite')).toBe(false)
    expect(isBuiltinRequest('node:nonesuch')).toBe(false)
    expect(isBuiltinRequest('lodash')).toBe(false)
  })
})
