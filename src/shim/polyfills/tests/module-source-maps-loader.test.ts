// `module.findSourceMap` through the shim's own loader: a file `require` evaluates while source maps are on has its
// map found, and a file it ran before, a bundle it never saw and a file under `node_modules` do not, as Node's rules say.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { loadObservers } from '../module-hooks.js'
import { observeSourceMap } from '../module-find-source-map.js'
import ModuleExport, * as moduleNamespace from '../module.js'
import { Module } from '../module-class.js'
import { constants } from '../module-compile-cache.js'
import { SourceMap } from '../module-source-map.js'
import { getSourceMapsSupport, setSourceMapsSupport } from '../module-source-maps.js'

/** What `require('module')` holds of the source-map and compile-cache names, which the class types as unknown members. */
interface SourceMapMembers {
  SourceMap: typeof SourceMap
  constants: typeof constants
  enableCompileCache: () => unknown
  findSourceMap: (path: string) => unknown
  flushCompileCache: () => unknown
  getCompileCacheDir: () => unknown
  getSourceMapsSupport: () => unknown
}
const ModuleDefault = ModuleExport as unknown as SourceMapMembers

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const files = new Map<string, string>()
// Each test loads files of its own name: the maps a loader has seen outlive a test, as they do a call of `require`.
const MAP = '{"version":3,"file":"a.js","sources":["a.ts"],"sourcesContent":["export const a = 1"],"names":["a"],"mappings":"AAAA,MAAM,CAACA"}'

beforeEach(() => {
  files.clear()
  ;(globalThis as GlobalWithOrivon).orivon = {
    fs: {
      readFileSync: (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('ENOENT'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
        return new TextEncoder().encode(text)
      }
    }
  } as unknown as Orivon
  for (const key of Object.keys(Module._cache)) delete Module._cache[key]
  setSourceMapsSupport(false)
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  setSourceMapsSupport(false)
})

const require = (): ReturnType<typeof moduleNamespace.createRequire> => moduleNamespace.createRequire(`${VIRTUAL_ROOT}/main.js`)

describe('module.findSourceMap over the shim loader', () => {
  it('registers one observer on the loader, however often the module is imported', async () => {
    expect(loadObservers.filter((observer) => observer === observeSourceMap)).toHaveLength(1)
    await import('../module-find-source-map.js')
    await import('../module.js')
    expect(loadObservers.filter((observer) => observer === observeSourceMap)).toHaveLength(1)
  })

  it('finds the map of a file `require` evaluated while source maps were on, by path and by file URL', () => {
    files.set('lib/a.js', 'exports.a = 1\n//# sourceMappingURL=a.js.map\n')
    files.set('lib/a.js.map', MAP)
    setSourceMapsSupport(true)
    expect(require()('./lib/a')).toEqual({ a: 1 })
    const map = moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/a.js`)
    expect(map).toBeInstanceOf(SourceMap)
    expect(map?.payload.sources).toEqual([`file://${VIRTUAL_ROOT}/lib/a.ts`])
    expect(map?.payload.sourceRoot).toBe('')
    expect(map?.lineLengths).toEqual([13, 29, 0])
    expect(map?.findOrigin(1, 8)).toEqual({ name: 'a', fileName: `file://${VIRTUAL_ROOT}/lib/a.ts`, lineNumber: 1, columnNumber: 8 })
    expect(moduleNamespace.findSourceMap(`file://${VIRTUAL_ROOT}/lib/a.js`)).toBe(map)
  })

  it('finds a map written as a data URL, and the file `sourceURL` names', () => {
    files.set('lib/b.js', `exports.b = 2\n//# sourceURL=/virtual/b.js\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(MAP).toString('base64')}\n`)
    setSourceMapsSupport(true)
    require()('./lib/b')
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/b.js`)?.payload.sources).toEqual([`file://${VIRTUAL_ROOT}/lib/a.ts`])
    expect(moduleNamespace.findSourceMap('/virtual/b.js')).toBe(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/b.js`))
  })

  it('finds nothing while source maps are off, for a file loaded before they were turned on, and for a file with no map', () => {
    files.set('lib/c.js', 'exports.a = 1\n//# sourceMappingURL=c.js.map\n')
    files.set('lib/c.js.map', MAP)
    files.set('lib/plain.js', 'exports.p = 1\n')
    require()('./lib/c')
    setSourceMapsSupport(true)
    require()('./lib/plain')
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/c.js`)).toBeUndefined()
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/plain.js`)).toBeUndefined()
    delete Module._cache[`${VIRTUAL_ROOT}/lib/c.js`]
    require()('./lib/c')
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/c.js`)).toBeDefined()
  })

  it('keeps a map after source maps are turned off, as Node does', () => {
    files.set('lib/d.js', 'exports.a = 1\n//# sourceMappingURL=d.js.map\n')
    files.set('lib/d.js.map', MAP)
    setSourceMapsSupport(true)
    require()('./lib/d')
    setSourceMapsSupport(false)
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/d.js`)).toBeDefined()
  })

  it('skips a file under node_modules unless nodeModules is set, for the load and for the question', () => {
    files.set('node_modules/dep/index.js', 'exports.d = 1\n//# sourceMappingURL=index.js.map\n')
    files.set('node_modules/dep/index.js.map', MAP)
    const path = `${VIRTUAL_ROOT}/node_modules/dep/index.js`
    setSourceMapsSupport(true)
    require()('./node_modules/dep/index.js')
    expect(moduleNamespace.findSourceMap(path)).toBeUndefined()
    setSourceMapsSupport(true, { nodeModules: true })
    expect(moduleNamespace.findSourceMap(path)).toBeUndefined()
    delete Module._cache[path]
    require()('./node_modules/dep/index.js')
    expect(moduleNamespace.findSourceMap(path)).toBeDefined()
    setSourceMapsSupport(true)
    expect(moduleNamespace.findSourceMap(path)).toBeUndefined()
  })

  it('leaves a file that does not run out of the answer, and a map that cannot be read as no map', () => {
    files.set('lib/throws.js', 'throw new Error("boom")\n//# sourceMappingURL=throws.js.map\n')
    files.set('lib/throws.js.map', MAP)
    files.set('lib/lost.js', 'exports.l = 1\n//# sourceMappingURL=lost.js.map\n')
    setSourceMapsSupport(true)
    expect(() => require()('./lib/throws')).toThrow('boom')
    expect(require()('./lib/lost')).toEqual({ l: 1 })
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/lost.js`)).toBeUndefined()
  })
})

describe('a map comment Node cannot read', () => {
  it.each([['a base64 data URL with no data', 'data:application/json;base64'], ['an address that is not one', 'http://']])('fails the require of the file, as Node does, for %s', (_name, value) => {
    files.set('lib/odd.js', `exports.odd = 1\n//# sourceMappingURL=${value}\n`)
    setSourceMapsSupport(true)
    expect(() => require()('./lib/odd')).toThrow()
    expect(Module._cache[`${VIRTUAL_ROOT}/lib/odd.js`]).toBeUndefined()
    expect(moduleNamespace.findSourceMap(`${VIRTUAL_ROOT}/lib/odd.js`)).toBeUndefined()
    setSourceMapsSupport(false)
    expect(require()('./lib/odd')).toEqual({ odd: 1 })
  })
})

describe('the source-map and compile-cache members of module', () => {
  it('are on the class and as named exports, the same objects', () => {
    for (const name of ['SourceMap', 'constants', 'enableCompileCache', 'findSourceMap', 'flushCompileCache', 'getCompileCacheDir', 'getSourceMapsSupport', 'setSourceMapsSupport'] as const) {
      expect((ModuleDefault as unknown as Record<string, unknown>)[name], name).toBeDefined()
      expect((moduleNamespace as unknown as Record<string, unknown>)[name], name).toBe((ModuleDefault as unknown as Record<string, unknown>)[name])
    }
    expect(ModuleDefault.constants).toBe(constants)
    expect(ModuleDefault.getSourceMapsSupport()).toBe(getSourceMapsSupport())
    expect(ModuleDefault.constants.compileCacheStatus.DISABLED).toBe(3)
  })

  it('answer without refusing', () => {
    expect(ModuleDefault.enableCompileCache()).toMatchObject({ status: 3 })
    expect(ModuleDefault.getCompileCacheDir()).toBeUndefined()
    expect(ModuleDefault.flushCompileCache()).toBeUndefined()
    expect(ModuleDefault.findSourceMap('/nowhere.js')).toBeUndefined()
    expect(new ModuleDefault.SourceMap({ version: 3, sources: [], mappings: '' }).findEntry(0, 0)).toEqual({})
  })
})
