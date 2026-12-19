import { describe, expect, it } from 'vitest'
import { SHIM_MODULE_MAP } from '../../module-map.js'
import { builtinModules, isBuiltin } from '../module.js'

/** The rows of the table that Node exposes only as `node:<name>`. */
const prefixOnly = SHIM_MODULE_MAP.filter((entry) => entry.prefixOnly === true).map((entry) => entry.specifier)

describe('module.builtinModules and isBuiltin', () => {
  it('list a node:-only module with its prefix, as Node does', () => {
    expect(prefixOnly).toContain('sqlite')
    for (const name of prefixOnly) {
      expect(builtinModules).toContain(`node:${name}`)
      expect(builtinModules).not.toContain(name)
    }
    expect(builtinModules).toContain('fs')
  })

  it('a node:-only module is a builtin only with the prefix', () => {
    for (const name of prefixOnly) {
      expect(isBuiltin(`node:${name}`)).toBe(true)
      expect(isBuiltin(name)).toBe(false)
    }
    expect(isBuiltin('fs')).toBe(true)
    expect(isBuiltin('node:fs')).toBe(true)
  })
})
