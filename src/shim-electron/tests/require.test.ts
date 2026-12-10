// The table behind the runtime's `require`, and the page's global `require` over it.

import { describe, expect, it } from 'vitest'
import { createModuleTable, installPageRequire } from '../require.js'
import type { RealmGlobal } from '../seams.js'

function thrown (run: () => unknown): { name?: string, reason?: string, api?: string, code?: string, message?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

describe('createModuleTable', () => {
  it('answers a module by the specifier it was defined under, and a bare one by its node: name too', () => {
    const table = createModuleTable()
    const fs = {}
    const sqlite = {}
    table.define('fs', fs)
    table.define('node:sqlite', sqlite)
    expect(table.require('fs')).toBe(fs)
    expect(table.require('node:fs')).toBe(fs)
    expect(table.require('node:sqlite')).toBe(sqlite)
    expect(table.has('node:fs')).toBe(true)
    expect(table.has('sqlite')).toBe(false)
  })

  it('a later define replaces an earlier one', () => {
    const table = createModuleTable()
    table.define('path', { first: true })
    const second = { first: false }
    table.define('path', second)
    expect(table.require('path')).toBe(second)
  })

  it('throws MODULE_NOT_FOUND by name for anything else, saying what a page can require', () => {
    const table = createModuleTable()
    for (const specifier of ['sqlite', 'cluster', './renderer/main.js', 'left-pad']) {
      const error = thrown(() => table.require(specifier))
      expect(error).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', code: 'MODULE_NOT_FOUND', api: `require('${specifier}')` })
      expect(error.message).toContain(`Cannot find module '${specifier}'`)
      expect(error.message).toMatch(/Node built-in modules .* and `electron`/)
    }
  })
})

describe('installPageRequire', () => {
  it("makes the runtime's require the page's global require, by a plain assignment the page may replace", () => {
    const table = createModuleTable()
    const electron = {}
    table.define('electron', electron)
    const global: RealmGlobal = {}
    installPageRequire(global, table)
    const pageRequire = global.require as (specifier: string) => unknown
    expect(pageRequire).toBe(table.require)
    expect(pageRequire('electron')).toBe(electron)
    expect(Object.getOwnPropertyDescriptor(global, 'require')).toMatchObject({ writable: true, configurable: true, enumerable: true })
    expect(thrown(() => pageRequire('./app.js'))).toMatchObject({ code: 'MODULE_NOT_FOUND' })
  })
})
