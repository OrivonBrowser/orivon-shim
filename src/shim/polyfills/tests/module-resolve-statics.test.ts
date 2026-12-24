// The statics of `Module` that resolution is made of, held to Node 24's: the shape of each (name, length, what is
// enumerable), `_findPath`, `_resolveLookupPaths` and `_initPaths` called directly, `_extensions` read at call time, and
// the replacement of `_stat`, `_readPackage`, `_findPath`, `_resolveLookupPaths` and `_nodeModulePaths` by a library, which every
// later lookup must go through.

import NodeModule from 'node:module'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { Sides } from './module-resolve-harness.js'

interface Statics {
  _findPath: (request: string, paths: unknown, isMain?: boolean) => string | false
  _resolveFilename: (request: string, parent?: unknown, isMain?: boolean, options?: unknown) => string
  _resolveLookupPaths: (request: string, parent?: unknown) => string[] | null
  _nodeModulePaths: (from: string) => string[]
  _initPaths: () => void
  _stat: (filename: string) => number
  _readPackage: (requestPath: string) => unknown
  _pathCache: Record<string, string>
  _extensions: Record<string, unknown>
  globalPaths: string[]
  findPackageJSON: (...args: unknown[]) => string | undefined
}

describe.skipIf(process.platform === 'win32')('the statics of Module against Node 24', () => {
  const sides = new Sides()
  const shim = sides.shimModule as unknown as Statics
  const node = NodeModule as unknown as Statics
  const warned: string[] = []
  const noise = (): void => {
    vi.spyOn(process, 'emitWarning').mockImplementation(((message: unknown) => { warned.push(String(message)) }) as typeof process.emitWarning)
  }
  const inRoot = (side: 'node' | 'shim', path: string): string => `${side === 'node' ? sides.diskRoot : VIRTUAL_ROOT}/${path}`
  const text = (side: 'node' | 'shim') => (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'string' ? item.replaceAll(side === 'node' ? sides.diskRoot : VIRTUAL_ROOT, '<root>') : item) ?? 'null')
  const both = <T>(run: (side: 'node' | 'shim', statics: Statics) => T): { node: unknown, shim: unknown } => {
    const attempt = (side: 'node' | 'shim'): unknown => {
      try {
        return text(side)(run(side, side === 'node' ? node : shim))
      } catch (error) {
        return { threw: text(side)({ name: (error as Error).name, code: (error as { code?: string }).code, message: (error as Error).message, ...((error as { requireStack?: string[] }).requireStack === undefined ? {} : { requireStack: (error as { requireStack: string[] }).requireStack }) }) }
      }
    }
    return { node: attempt('node'), shim: attempt('shim') }
  }

  beforeAll(() => { sides.open() })
  afterAll(() => { sides.close() })
  afterEach(() => {
    vi.restoreAllMocks()
    warned.length = 0
  })

  it('has each static in the shape Node gives it: an anonymous assigned function of Node\'s length, or an enumerable object', () => {
    for (const key of ['_findPath', '_resolveFilename', '_resolveLookupPaths', '_nodeModulePaths', '_initPaths'] as const) {
      const wanted = Object.getOwnPropertyDescriptor(NodeModule, key) as PropertyDescriptor
      const got = Object.getOwnPropertyDescriptor(shim, key) as PropertyDescriptor
      expect([key, got.enumerable, got.writable, got.configurable, (got.value as { name: string }).name, (got.value as { length: number }).length])
        .toEqual([key, wanted.enumerable, wanted.writable, wanted.configurable, (wanted.value as { name: string }).name, (wanted.value as { length: number }).length])
    }
    for (const key of ['_pathCache', 'globalPaths'] as const) {
      const wanted = Object.getOwnPropertyDescriptor(NodeModule, key) as PropertyDescriptor
      const got = Object.getOwnPropertyDescriptor(shim, key) as PropertyDescriptor
      expect([key, got.enumerable, got.writable, got.configurable]).toEqual([key, wanted.enumerable, wanted.writable, wanted.configurable])
    }
    for (const key of ['_stat', '_readPackage'] as const) {
      const wanted = Object.getOwnPropertyDescriptor(NodeModule, key) as PropertyDescriptor
      const got = Object.getOwnPropertyDescriptor(shim, key) as PropertyDescriptor
      expect([key, typeof got.get, typeof got.set, got.enumerable, got.configurable]).toEqual([key, typeof wanted.get, typeof wanted.set, wanted.enumerable, wanted.configurable])
    }
    expect(Array.isArray(shim.globalPaths)).toBe(true)
  })

  it('_findPath answers what Node answers for a request, some folders and the isMain flag', () => {
    const requests: Array<[string, string[]]> = [
      ['plain', ['node_modules']], ['plain', ['nested/node_modules', 'node_modules']], ['plain', []], ['plain', ['nowhere/node_modules']], ['./file', ['.']], ['./file', ['lib']], ['../file', ['lib']],
      ['file', ['']], ['lib/', ['']], ['lib/.', ['']], ['./lib/..', ['']], ['subexp/feature', ['node_modules']], ['subexp/hidden', ['node_modules']], ['nonesuch', ['node_modules']],
      ['@scope/exp/sub', ['node_modules']], ['nomain', ['node_modules']], ['deadmain', ['node_modules']], ['/__ROOT__/lib/a', ['nowhere']], ['/__ROOT__/lib', []], ['/__ROOT__/nope', ['x']]
    ]
    for (const [request, folders] of requests) {
      const answers = both((side, statics) => {
        const root = side === 'node' ? sides.diskRoot : VIRTUAL_ROOT
        const paths = folders.map((folder) => folder === '' ? root : folder === '.' ? root : `${root}/${folder}`)
        const asked = request.replace('/__ROOT__', root)
        return statics._findPath(asked, paths, false)
      })
      expect([request, folders, answers.shim]).toEqual([request, folders, answers.node])
    }
  })

  it('_findPath refuses a folder that is not a string, and answers false for no folders, as Node does', () => {
    const answers = both((_side, statics) => [statics._findPath('x', undefined, false), statics._findPath('x', [], false), statics._findPath('x', null, false)])
    expect(answers.shim).toEqual(answers.node)
    const refused = both((side, statics) => statics._findPath('x', [5], false))
    expect(refused.shim).toEqual(refused.node)
    expect(refused.shim).toMatchObject({ threw: { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' } })
  })

  it('_resolveLookupPaths answers null for a builtin, the parent\'s folder for a relative request and the parent\'s paths then the global ones for a bare one', () => {
    const parentOf = (side: 'node' | 'shim', filename: string | undefined): unknown => {
      const Module = (side === 'node' ? NodeModule : sides.shimModule) as unknown as new (id: string) => { filename: string | null, paths: string[], id: string }
      const parent = new Module(filename ?? '')
      parent.filename = filename === undefined ? null : filename
      parent.paths = [`${filename === undefined ? '/x' : filename}/node_modules`]
      return parent
    }
    for (const request of ['fs', 'node:fs', './x', '../x', '.', '..', '.x', '..x', '/abs', 'bare', '@scope/bare', '']) {
      for (const parentName of [undefined, '/root/a/b.js']) {
        const answers = both((side, statics) => {
          const parent = parentOf(side, parentName)
          const result = statics._resolveLookupPaths(request, parent)
          if (result === null) return null
          const own = (parent as { paths: string[] }).paths
          // a bare request: the parent's paths first, then the global ones, which differ by design
          return /^\.\.?(\/|$)/.test(request) ? result : { head: result.slice(0, own.length), tail: result.length - own.length > 0 }
        })
        expect([request, parentName, answers.shim]).toEqual([request, parentName, answers.node])
      }
    }
    expect(shim._resolveLookupPaths('./x', undefined)).toEqual(node._resolveLookupPaths('./x', undefined))
    expect(shim._resolveLookupPaths('bare', undefined)).toEqual(shim.globalPaths)
  })

  it('_initPaths makes globalPaths from NODE_PATH and the app\'s own folder only, and the lookup of a bare name ends in them', () => {
    const before = process.env.NODE_PATH
    process.env.NODE_PATH = `${VIRTUAL_ROOT}/nested/node_modules:${VIRTUAL_ROOT}/lib::/outside/the/app`
    try {
      shim._initPaths()
      expect(shim.globalPaths).toEqual([`${VIRTUAL_ROOT}/nested/node_modules`, `${VIRTUAL_ROOT}/lib`, '/outside/the/app', `${VIRTUAL_ROOT}/.node_modules`, `${VIRTUAL_ROOT}/.node_libraries`])
      expect(shim._resolveLookupPaths('bare', undefined)).toEqual(shim.globalPaths)
      expect(shim._resolveFilename('innerpkg', undefined)).toBe(`${VIRTUAL_ROOT}/nested/node_modules/innerpkg/index.js`)
      expect(() => shim._resolveFilename('innerpkg', undefined)).not.toThrow()
      // Node does the same for the entries NODE_PATH names, and then adds the folders of the person's own home and install
      node._initPaths()
      expect(node.globalPaths.slice(0, 3)).toEqual([`${VIRTUAL_ROOT}/nested/node_modules`, `${VIRTUAL_ROOT}/lib`, '/outside/the/app'])
      // With no NODE_PATH, whatever the computer that runs this has set.
      delete process.env.NODE_PATH
      shim._initPaths()
      expect(shim.globalPaths).toEqual([`${VIRTUAL_ROOT}/.node_modules`, `${VIRTUAL_ROOT}/.node_libraries`])
    } finally {
      if (before === undefined) delete process.env.NODE_PATH
      else process.env.NODE_PATH = before
      shim._initPaths()
      node._initPaths()
    }
  })

  it('reads _extensions when it looks, so a handler added for .ts finds ./custom, and removing it loses it again', () => {
    const answers = both((side, statics) => {
      const parent = { id: 'p', filename: inRoot(side, 'main.js'), paths: statics._nodeModulePaths(inRoot(side, '').replace(/\/$/, '')) }
      const without = (() => { try { return statics._resolveFilename('./custom', parent) } catch (error) { return (error as { code?: string }).code } })()
      for (const key of Object.keys(statics._pathCache)) if (key.startsWith('./custom\u0000')) delete statics._pathCache[key]
      statics._extensions['.ts'] = () => {}
      const withHandler = statics._resolveFilename('./custom', parent)
      delete statics._extensions['.ts']
      for (const key of Object.keys(statics._pathCache)) if (key.startsWith('./custom\u0000')) delete statics._pathCache[key]
      const after = (() => { try { return statics._resolveFilename('./custom', parent) } catch (error) { return (error as { code?: string }).code } })()
      return [without, withHandler, after]
    })
    expect(answers.shim).toEqual(answers.node)
    expect(answers.shim).toEqual(['MODULE_NOT_FOUND', '<root>/custom.ts', 'MODULE_NOT_FOUND'])
  })

  it('answers from Module._pathCache without looking again, and looks again once its entry is deleted', () => {
    const answers = both((side, statics) => {
      const paths = [inRoot(side, 'node_modules')]
      const first = statics._findPath('nomain', paths, false)
      const key = `nomain\u0000${paths.join('\u0000')}`
      statics._pathCache[key] = inRoot(side, 'planted.js')
      const planted = statics._findPath('nomain', paths, false)
      delete statics._pathCache[key]
      const again = statics._findPath('nomain', paths, false)
      return [first, planted, again, statics._pathCache[key]]
    })
    expect(answers.shim).toEqual(answers.node)
    expect(answers.shim).toEqual(['<root>/node_modules/nomain/index.js', '<root>/planted.js', '<root>/node_modules/nomain/index.js', '<root>/node_modules/nomain/index.js'])
  })

  it('goes through a replaced _stat, with Node\'s one experimental warning for the first replacement', () => {
    noise()
    const seen: string[] = []
    const original = shim._stat
    shim._stat = (filename: string) => { seen.push(filename); return original(filename) }
    shim._stat = (filename: string) => { seen.push(filename); return original(filename) }
    try {
      expect(shim._findPath('./data', [VIRTUAL_ROOT], false)).toBe(`${VIRTUAL_ROOT}/data.json`)
      expect(seen).toEqual(expect.arrayContaining([VIRTUAL_ROOT, `${VIRTUAL_ROOT}/data`, `${VIRTUAL_ROOT}/data.json`]))
    } finally {
      shim._stat = original
    }
    expect(warned.filter((message) => message.includes('Module._stat'))).toEqual(['Module._stat is an experimental feature and might change at any time'])
  })

  it('goes through a replaced _readPackage for a folder\'s main', () => {
    noise()
    const original = shim._readPackage
    const asked: string[] = []
    shim._readPackage = (requestPath: string) => {
      asked.push(requestPath)
      return { main: 'lib/m.js', exists: true, pjsonPath: `${requestPath}/package.json` }
    }
    try {
      expect(shim._findPath('mainnoext', [`${VIRTUAL_ROOT}/node_modules`], false)).toBe(`${VIRTUAL_ROOT}/node_modules/mainnoext/lib/m.js`)
      expect(asked).toContain(`${VIRTUAL_ROOT}/node_modules/mainnoext`)
    } finally {
      shim._readPackage = original
      delete shim._pathCache[`mainnoext\u0000${VIRTUAL_ROOT}/node_modules`]
    }
    expect(warned.filter((message) => message.includes('Module._readPackage'))).toHaveLength(1)
  })

  it('a function a library puts on _findPath, _resolveLookupPaths or _nodeModulePaths is the one _resolveFilename calls', () => {
    const calls: string[] = []
    const { _findPath, _resolveLookupPaths, _nodeModulePaths } = shim
    shim._findPath = function (request, paths, isMain) { calls.push(`findPath ${request}`); return _findPath.call(shim, request, paths, isMain) }
    shim._resolveLookupPaths = function (request, parent) { calls.push(`lookup ${request}`); return _resolveLookupPaths.call(shim, request, parent) }
    shim._nodeModulePaths = function (from) { calls.push(`nodeModulePaths ${from}`); return _nodeModulePaths.call(shim, from) }
    try {
      const parent = { id: 'p', filename: `${VIRTUAL_ROOT}/main.js`, paths: [`${VIRTUAL_ROOT}/node_modules`] }
      expect(shim._resolveFilename('strexp', parent)).toBe(`${VIRTUAL_ROOT}/node_modules/strexp/entry.js`)
      expect(shim._resolveFilename('plain', parent, false, { paths: [`${VIRTUAL_ROOT}/nested`] })).toBe(`${VIRTUAL_ROOT}/nested/node_modules/plain/index.js`)
    } finally {
      Object.assign(shim, { _findPath, _resolveLookupPaths, _nodeModulePaths })
    }
    expect(calls).toEqual(['lookup strexp', 'findPath strexp', `nodeModulePaths ${VIRTUAL_ROOT}/nested`, 'lookup plain', 'findPath plain'])
  })

  it('a replaced _resolveFilename is not called by anything inside resolution', () => {
    const calls: string[] = []
    const original = shim._resolveFilename
    shim._resolveFilename = function (request) { calls.push(request); return 'patched' }
    try {
      expect(shim._findPath('strexp', [`${VIRTUAL_ROOT}/node_modules`], false)).toBe(`${VIRTUAL_ROOT}/node_modules/strexp/entry.js`)
      expect(shim.findPackageJSON('plain', `${VIRTUAL_ROOT}/main.js`)).toBe(`${VIRTUAL_ROOT}/node_modules/plain/package.json`)
    } finally {
      shim._resolveFilename = original
    }
    expect(calls).toEqual([])
  })
})
