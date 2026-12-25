// The table behind the runtime's `require`, and the page's global `require` over it.

import { describe, expect, it } from 'vitest'
import { createModuleTable, createResolver, installPageRequire, placeIn } from '../require.js'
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

describe('placeIn', () => {
  it('folds . and .. against the folder, and takes an absolute request as it is', () => {
    expect(placeIn('/app/electron', '../workers/main.js')).toBe('/app/workers/main.js')
    expect(placeIn('/app/electron', './a/./b/../c')).toBe('/app/electron/a/c')
    expect(placeIn('/app', '../../..')).toBe('/')
    expect(placeIn('/app/electron', '/abs/x.js')).toBe('/abs/x.js')
  })
})

describe('createResolver (require.resolve)', () => {
  const FILES = new Set(['/app/workers/main.js', '/app/lib/index.js', '/app/data.json', '/app/electron/preload.js'])
  const table = createModuleTable()
  table.define('fs', {})
  table.define('node:sqlite', {})
  const resolveFrom = createResolver(table, (path) => FILES.has(path))

  it('answers a built-in by the name it was asked for', () => {
    const resolve = resolveFrom('/app/electron')
    expect([resolve('fs'), resolve('node:fs'), resolve('node:sqlite')]).toEqual(['fs', 'node:fs', 'node:sqlite'])
  })

  it('answers the absolute path of a file a relative request names from the module\'s folder', () => {
    const resolve = resolveFrom('/app/electron')
    expect(resolve('../workers/main.js')).toBe('/app/workers/main.js')
    expect(resolve('..' + '/workers/main.js')).toBe('/app/workers/main.js')
    expect(resolve('/app/workers/main.js')).toBe('/app/workers/main.js')
  })

  it('tries Node\'s suffixes and a folder\'s index', () => {
    const resolve = resolveFrom('/app/electron')
    expect(resolve('../workers/main')).toBe('/app/workers/main.js')
    expect(resolve('../data')).toBe('/app/data.json')
    expect(resolve('../lib')).toBe('/app/lib/index.js')
    expect(resolve('./preload')).toBe('/app/electron/preload.js')
  })

  it('never answers a path nothing is at: MODULE_NOT_FOUND, as Node', () => {
    const resolve = resolveFrom('/app/electron')
    for (const request of ['../workers/gone.js', './nothing', '/etc/passwd', '..', '.']) {
      const error = thrown(() => resolve(request))
      expect(error, request).toMatchObject({ code: 'MODULE_NOT_FOUND', name: 'ElectronShimError', api: `require.resolve('${request}')` })
      expect(error.message).toContain(`Cannot find module '${request}'`)
    }
  })

  it('does not search for a package: a name that is no built-in is MODULE_NOT_FOUND', () => {
    const error = thrown(() => resolveFrom('/app/electron')('left-pad'))
    expect(error).toMatchObject({ code: 'MODULE_NOT_FOUND' })
    expect(error.message).toContain('A package is not searched for')
  })

  it('refuses a relative request of a page script, which has no folder, and still answers an absolute one', () => {
    const resolve = resolveFrom(undefined)
    expect(thrown(() => resolve('../workers/main.js'))).toMatchObject({ code: 'MODULE_NOT_FOUND' })
    expect(resolve('/app/workers/main.js')).toBe('/app/workers/main.js')
    expect(resolve('fs')).toBe('fs')
  })

  it('refuses a request that is no string, as Node does', () => {
    expect(thrown(() => resolveFrom('/app')(7 as unknown as string))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
  })
})
