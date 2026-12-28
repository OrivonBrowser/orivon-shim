// How a require is answered, held to Node's own beside it: the same files, in a temporary directory for Node and in the
// app's fs for the shim, run through the same scenario, and the two answers compared. What Node's loader does that a
// library built on it relies on (replacing Module._load, Module._resolveFilename or an entry of Module._extensions, the
// order the cache and the parent's children are kept in, how a cycle and a throw are handled) is each a scenario here.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import { itBesideNode, moduleSides, nodeClass, patched, scrub, shimClass, thrown, type Mod } from '../../tests/support/module-sides.js'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { loadObservers, loadWithHooks, resolveWithHooks } from '../module-hooks.js'

const { both, compare } = moduleSides()

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))

/** What `script` leaves on `globalThis.__PROBE` when esbuild bundles it through the package's own plugin and it runs as a `<script>` tag runs it. */
async function bundledProbe (script: string, minify: boolean): Promise<unknown> {
  const built = await esbuild.build({
    stdin: { contents: script, resolveDir: REPO_ROOT, sourcefile: 'module-probe.cjs', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    minify,
    write: false,
    plugins: [shimEsbuildPlugin()],
    logLevel: 'silent'
  })
  const [output] = built.outputFiles
  if (output === undefined) throw new Error('esbuild produced no output for the probe')
  const record = globalThis as unknown as { __PROBE?: unknown }
  delete record.__PROBE
  // eslint-disable-next-line no-new-func -- runs esbuild's own IIFE output, the same way a <script> tag would.
  new Function(output.text)()
  const probe = record.__PROBE
  delete record.__PROBE
  return probe
}

describe('Module._load and Module._resolveFilename, the functions every require goes through', () => {
  itBesideNode('asks _load for every request and _resolveFilename only when the file is not already known to the requirer', () => {
    const calls = compare({ 'c.js': 'module.exports = { c: 1 }' }, (side) => {
      const seen: unknown[] = []
      const { Module } = side
      const load = Module._load
      const resolveFilename = Module._resolveFilename
      return patched(side, '_load', function (this: unknown, request, parent, isMain) {
        seen.push(['load', request, parent?.id.split('/').pop(), isMain, this === Module])
        return Reflect.apply(load, this, [request, parent, isMain])
      }, () => patched(side, '_resolveFilename', function (this: unknown, request, parent, isMain, options) {
        seen.push(['resolve', request, parent?.id.split('/').pop(), isMain, options === undefined ? 'no options' : 'options'])
        return Reflect.apply(resolveFilename, this, [request, parent, isMain, options])
      }, () => {
        const r = side.require
        r('./c.js'); r('./c.js'); r('./c'); r('./c')
        r.resolve('./c', { paths: [side.root] })
        r('fs'); r('node:fs'); r('fs')
        return seen
      }))
    })
    expect(calls).toEqual([
      ['load', './c.js', 'main.js', false, true], ['resolve', './c.js', 'main.js', false, 'no options'],
      ['load', './c.js', 'main.js', false, true],
      ['load', './c', 'main.js', false, true], ['resolve', './c', 'main.js', false, 'no options'],
      ['load', './c', 'main.js', false, true], ['resolve', './c', 'main.js', false, 'no options'],
      ['resolve', './c', 'main.js', false, 'options'],
      ['load', 'fs', 'main.js', false, true], ['resolve', 'fs', 'main.js', false, 'no options'],
      ['load', 'node:fs', 'main.js', false, true],
      ['load', 'fs', 'main.js', false, true], ['resolve', 'fs', 'main.js', false, 'no options']
    ])
  })

  it('returns what a replaced _load answers, with no file looked for', () => {
    compare({}, (side) => patched(side, '_load', (request) => request === 'stub' ? { stub: true } : 'passed on', () => [side.require('stub'), side.require('other')]))
    const [shim] = both({})
    expect(patched(shim, '_load', () => 1, () => shim.require('anything'))).toBe(1)
  })

  it('goes through a replaced _resolveFilename, so a request can be pointed at another file', () => {
    expect(compare({ 'real.js': 'module.exports = "real"' }, (side) => patched(side, '_resolveFilename', (request) => request === 'alias' ? `${side.root}/real.js` : request, () => side.require('alias')))).toBe('real')
  })

  it('answers a builtin by name, with or without the node: prefix, and refuses an unknown node: name', () => {
    const [shim, node] = both({})
    for (const side of [shim, node]) {
      expect(side.Module._load('fs', null, false)).toBe(side.require('node:fs'))
      expect(side.Module._load('node:fs', null, false)).toBe(side.Module._load('fs', null, false))
    }
    expect(() => shim.Module._load('node:nonesuch', null, false)).toThrow(OrivonShimError)
    expect(() => shim.Module._load('node:nonesuch', null, false)).toThrow(/node:nonesuch/)
    expect(thrown(() => node.Module._load('node:nonesuch', null, false))).toMatchObject({ code: 'ERR_UNKNOWN_BUILTIN_MODULE' })
  })

  it('names a missing file and the modules that required it, as Node does', () => {
    compare({ 'one.js': "require('./two')", 'two.js': "require('./gone')" }, (side) => thrown(() => side.require('./one')))
    const [shim] = both({ 'one.js': "require('./two')", 'two.js': "require('./gone')" })
    let error: unknown
    try { shim.require('./one') } catch (caught) { error = caught }
    expect(error).toMatchObject({ code: 'MODULE_NOT_FOUND', requireStack: [`${VIRTUAL_ROOT}/two.js`, `${VIRTUAL_ROOT}/one.js`, `${VIRTUAL_ROOT}/main.js`] })
  })
})

describe('the cache, Module._cache', () => {
  itBesideNode('is keyed by the resolved file name and shared by every require', () => {
    compare({ 'a.js': 'module.exports = { n: Math.random() }' }, (side) => {
      const r = side.require
      const first = r('./a.js')
      const entry = side.Module._cache[`${side.root}/a.js`]
      return [r.cache === side.Module._cache, r.extensions === side.Module._extensions, entry?.exports === first, entry?.loaded, entry?.id, entry?.filename, r('./a') === first, Object.keys(side.Module._cache).filter((key) => key.startsWith(side.root))]
    })
  })

  itBesideNode('loads a file again once its entry is deleted, and gives the same answer after that', () => {
    compare({ 'a.js': 'module.exports = { n: Math.random() }' }, (side) => {
      const r = side.require
      const first = r('./a.js')
      delete side.Module._cache[`${side.root}/a.js`]
      const second = r('./a.js')
      return [first === second, r('./a.js') === second]
    })
  })

  it('takes a module out of the cache and out of its requirer\'s children when it throws, and the next require runs it again', () => {
    compare({
      'bad.js': 'exports.partial = true; throw new Error("boom")',
      'user.js': "try { require('./bad') } catch (e) { exports.caught = e.message } exports.children = module.children.length; exports.cached = Object.keys(require.cache).filter((key) => key.endsWith('bad.js')).length"
    }, (side) => {
      const result = side.require('./user')
      return [result, thrown(() => side.require('./bad')), thrown(() => side.require('./bad'))]
    })
  })

  itBesideNode('keeps the first requirer as parent and adds the module to the children of every requirer, once', () => {
    compare({
      'shared.js': 'module.exports = {}',
      'x.js': "require('./shared'); require('./shared')",
      'y.js': "require('./shared'); require('./shared.js')"
    }, (side) => {
      side.require('./x')
      side.require('./y')
      const at = (name: string): Mod => side.Module._cache[`${side.root}/${name}.js`] as Mod
      const base = (module: Mod | null | undefined): unknown => module === null || module === undefined ? module : module.id.split('/').pop()
      return ['x', 'y', 'shared'].map((name) => [name, base(at(name).parent), at(name).children.map((child) => base(child))])
    })
  })

  it('answers a cycle with the exports so far, and warns when the cycle reads a member that is not there yet', () => {
    const warnings = { shim: [] as string[], node: [] as string[] }
    const [shim, node] = both({
      'a.js': "exports.name = 'a'; exports.b = require('./b'); exports.done = true",
      'b.js': "const a = require('./a'); exports.sawA = JSON.stringify(a); exports.missing = a.later; exports.esModule = a.__esModule; exports.proto = Object.getPrototypeOf(a) === Object.prototype"
    })
    const emit = vi.spyOn(process, 'emitWarning').mockImplementation((message: unknown) => { warnings[current].push(String(message)) })
    let current: 'shim' | 'node' = 'shim'
    const results: Record<string, unknown> = {}
    for (const side of [shim, node]) {
      current = side.name
      const a = side.require('./a') as { b: unknown, done: boolean }
      results[side.name] = [a, Object.getPrototypeOf(a) === Object.prototype]
    }
    emit.mockRestore()
    expect(results.shim).toEqual(results.node)
    expect(results.shim).toEqual([{ name: 'a', b: { sawA: '{"name":"a"}', missing: undefined, esModule: undefined, proto: false }, done: true }, true])
    expect(warnings.shim).toEqual(warnings.node)
    // JSON.stringify asks for a toJSON, which a cycle is warned of as well.
    expect(warnings.shim).toEqual(["toJSON", "later"].map((name) => `Accessing non-existent property '${name}' of module exports inside circular dependency`))
  })
})

describe('Module._extensions, the handler of each file type', () => {
  itBesideNode('has Node\'s three handlers and calls the one registered for a file\'s extension with the module and the file name, on the table', () => {
    compare({ 'z.fx': 'text of z', 'data.json': '{"k": 1}' }, (side) => {
      const calls: unknown[] = []
      const { Module } = side
      Module._extensions['.fx'] = function (this: unknown, module, filename) {
        calls.push([this === Module._extensions, module instanceof Module, filename, module.loaded, module.filename === filename, module.id === filename, (module.paths ?? []).length > 0, module.parent === undefined])
        module.exports = 'fx'
      }
      try {
        return [Object.keys(Module._extensions).filter((key) => key !== '.fx'), side.require('./z.fx'), calls, side.require('./data.json')]
      } finally {
        delete Module._extensions['.fx']
      }
    })
  })

  itBesideNode('uses the longest registered extension, so a handler can own .test.js', () => {
    compare({ 'q.test.js': 'module.exports = "plain"' }, (side) => {
      const seen: string[] = []
      const handlers = side.Module._extensions
      const before = side.require('./q.test.js')
      delete side.Module._cache[`${side.root}/q.test.js`]
      handlers['.test.js'] = (module) => { seen.push('handled'); module.exports = 'special' }
      try {
        return [before, side.require('./q.test.js'), seen]
      } finally {
        delete handlers['.test.js']
      }
    })
  })

  it('lets a handler wrap the one it replaces, which is how a loader that transforms source works', () => {
    compare({ 'm.js': 'module.exports = 1' }, (side) => {
      const handlers = side.Module._extensions
      const original = handlers['.js']
      const compiled: string[] = []
      handlers['.js'] = function (this: unknown, module, filename) {
        const proto = Object.getPrototypeOf(module) as { _compile: (this: Mod, content: string, filename: string) => unknown }
        const compile = proto._compile
        module._compile = function (this: Mod, content: string, name: string) { compiled.push(content); return Reflect.apply(compile, this, ['module.exports = 2', name]) } as never
        return Reflect.apply(original as (...args: unknown[]) => unknown, this, [module, filename])
      }
      try {
        return [side.require('./m'), compiled]
      } finally {
        handlers['.js'] = original
      }
    })
  })

  it('throws Node\'s TypeError when the handler of a file\'s extension is gone', () => {
    compare({ 'b.js': 'module.exports = 1' }, (side) => {
      const handlers = side.Module._extensions
      // Resolution tries the extensions in the order of the table's keys, so the table is put back key for key.
      const entries = Object.entries(handlers)
      delete handlers['.js']
      try {
        return thrown(() => side.require('./b.js'))
      } finally {
        for (const key of Object.keys(handlers)) delete handlers[key]
        for (const [key, handler] of entries) handlers[key] = handler
      }
    })
  })

  it('reads a .json file as JSON and names the file when it is not', () => {
    compare({ 'data.json': '{"k": 1}', 'bad.json': '{ nope' }, (side) => [side.require('./data.json'), (thrown(() => side.require('./bad.json')) as { name: string }).name])
    const [shim] = both({ 'bad.json': '{ nope' })
    expect(() => shim.require('./bad.json')).toThrow(`${VIRTUAL_ROOT}/bad.json: `)
  })
})

describe('Module.prototype.load and require', () => {
  it('loads a file into the module and sets what a handler may read, once', () => {
    compare({ 'c.js': 'module.exports = { c: 1 }' }, (side) => {
      const module = new side.Module(`${side.root}/c.js`)
      module.load(`${side.root}/c.js`)
      return [module.loaded, module.exports, (module.paths ?? []).length > 0, thrown(() => module.load(`${side.root}/c.js`))]
    })
  })

  it('checks the id it is asked for', () => {
    compare({}, (side) => {
      const module = new side.Module(`${side.root}/p.js`)
      return [5, '', undefined, null, {}].map((id) => thrown(() => module.require(id)))
    })
  })

  itBesideNode('compiles the file with exports, require, module, __filename and __dirname, and `this` as exports', () => {
    compare({ 'k.js': 'exports.args = [typeof exports, typeof require, typeof module, __filename, __dirname]; exports.self = this === exports; exports.sameModule = module.exports === exports' }, (side) => side.require('./k'))
  })
})

describe('Module._compile and the load observers', () => {
  it('tells each observer a file\'s name and text before it is evaluated, for a .js file and not for a .json one', () => {
    const [shim] = both({ 'o.js': 'globalThis.__loadObserved = (globalThis.__loadObserved ?? 0) + 1; module.exports = 1', 'o.json': '{}' })
    const seen: unknown[] = []
    const observer = (filename: string, source: string): void => { seen.push([filename, source, (globalThis as { __loadObserved?: number }).__loadObserved]) }
    loadObservers.push(observer)
    try {
      shim.require('./o')
      shim.require('./o.json')
    } finally {
      loadObservers.splice(loadObservers.indexOf(observer), 1)
      delete (globalThis as { __loadObserved?: number }).__loadObserved
    }
    expect(seen).toEqual([[`${VIRTUAL_ROOT}/o.js`, 'globalThis.__loadObserved = (globalThis.__loadObserved ?? 0) + 1; module.exports = 1', undefined]])
  })

  it('has seams that change nothing while nothing is registered', () => {
    expect(resolveWithHooks('./x', '/p.js', (specifier) => `${specifier}!`)).toBe('./x!')
    expect(loadWithHooks('/x.js', (name) => ({ format: 'commonjs', source: name }))).toEqual({ format: 'commonjs', source: '/x.js' })
  })

  it('evaluates a text a load hook says is an ES module', () => {
    const module = new shimClass(`${VIRTUAL_ROOT}/e.js`)
    ;(module as unknown as { _compile: (content: string, filename: string, format: string) => void })._compile('export const a = 1', `${VIRTUAL_ROOT}/e.js`, 'module')
    expect((module.exports as { a: number }).a).toBe(1)
  })
})

describe('require.resolve, require.resolve.paths and the arguments of a require', () => {
  const tree = { 'c.js': 'module.exports = 1', 'sub/c.js': 'module.exports = 2' }

  itBesideNode('resolves from the paths asked for, and from the requirer\'s directory otherwise', () => {
    compare(tree, (side) => [side.require.resolve('./c'), side.require.resolve('./c', { paths: [`${side.root}/sub`] }), side.require.resolve('./c.js', { paths: [side.root] }), side.require.resolve('fs'), side.require.resolve('node:fs')])
  })

  it('checks what it is given', () => {
    compare(tree, (side) => [
      thrown(() => side.require.resolve(5)),
      thrown(() => side.require.resolve('./c', { paths: 'x' })),
      thrown(() => side.require.resolve.paths(5)),
      thrown(() => side.require('')),
      thrown(() => side.require(undefined)),
      thrown(() => side.require('./nonesuch'))
    ])
  })

  it('answers resolve.paths with the requirer\'s directory for a relative request, and null for a builtin', () => {
    compare(tree, (side) => [side.require.resolve.paths('./x'), side.require.resolve.paths('fs'), side.require.resolve.paths('node:fs')])
  })

  itBesideNode('answers resolve.paths for a package name with the node_modules folders above the requirer, up to the root', () => {
    for (const side of both(tree)) {
      const paths = side.require.resolve.paths('some-package') as string[]
      expect(paths[0]).toBe(`${side.root}/node_modules`)
      expect(paths).toContain('/node_modules')
    }
  })
})

describe('Module._preloadModules', () => {
  it('does nothing for what is not an array, and has Node\'s length', () => {
    const [shim, node] = both({})
    expect([shim.Module._preloadModules('x'), shim.Module._preloadModules(undefined), shim.Module._preloadModules.length]).toEqual([node.Module._preloadModules('x'), node.Module._preloadModules(undefined), node.Module._preloadModules.length])
  })

  itBesideNode('requires each request from the working directory, while isPreloading is true on every module, and not after', () => {
    const [shim, node] = both({ 'pre.js': 'exports.during = module.isPreloading; exports.parentPaths = module.parent.paths.length > 0; exports.parentId = module.parent.id; exports.parentFilename = module.parent.filename' })
    const results: unknown[] = []
    for (const side of [shim, node]) {
      vi.spyOn(process, 'cwd').mockReturnValue(side.root)
      const before = new side.Module('x').isPreloading
      const returned = side.Module._preloadModules(['./pre'])
      const after = new side.Module('x').isPreloading
      results.push(scrub(side, [returned, before, after, side.Module._cache[`${side.root}/pre.js`]?.exports]))
      vi.restoreAllMocks()
    }
    expect(results[0]).toEqual(results[1])
    expect(results[0]).toEqual(['<undefined>', false, false, { during: true, parentPaths: true, parentId: 'internal/preload', parentFilename: null }])
  })

  it('leaves isPreloading true when a request fails, as Node does, until the next call', () => {
    const [shim] = both({})
    vi.spyOn(process, 'cwd').mockReturnValue(shim.root)
    expect(() => shim.Module._preloadModules(['./nonesuch'])).toThrow(/Cannot find module/)
    expect(new shim.Module('x').isPreloading).toBe(true)
    shim.Module._preloadModules([])
    expect(new shim.Module('x').isPreloading).toBe(false)
  })
})

describe('Module._debug', () => {
  it('is Node\'s deprecated function: no argument, prints nothing unless NODE_DEBUG names module', () => {
    const [shim, node] = both({})
    for (const side of [shim, node]) {
      expect([side.Module._debug.name, side.Module._debug.length]).toEqual(['deprecated', 0])
      expect(side.Module._debug('a message')).toBeUndefined()
    }
  })

  it('is named deprecated in a bundle too, where esbuild renames a function that shares its name with another module\'s', async () => {
    for (const minify of [false, true]) {
      expect(await bundledProbe("globalThis.__PROBE = require('module')._debug.name", minify), `minify ${String(minify)}`).toBe(nodeClass._debug.name)
    }
  }, 60_000)
})

describe('createRequire of a page\'s own address', () => {
  it('loads a file beside it from the app\'s folder, as Node does from a file URL', () => {
    const [shim, node] = both({ 'sub.js': 'exports.here = 1' })
    vi.stubGlobal('location', { origin: 'https://app.test' })
    try {
      const fromPage = shim.Module.createRequire('https://app.test/page.js')('./sub.js')
      expect(fromPage).toEqual(node.Module.createRequire(`${node.root}/page.js`)('./sub.js'))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Module.runMain', () => {
  /** The shim's runMain with `process.argv[1]` and `process.mainModule` put back afterwards. */
  function runMain (entry: string | undefined, argv1?: string): { mainModule: Mod | undefined, error: unknown } {
    const argv = process.argv[1]
    const mainModule = (process as unknown as { mainModule?: Mod | undefined }).mainModule
    if (argv1 !== undefined) process.argv[1] = argv1
    let error: unknown
    try {
      if (entry === undefined) shimClass.runMain()
      else shimClass.runMain(entry)
    } catch (caught) {
      error = caught
    }
    const loaded = (process as unknown as { mainModule?: Mod | undefined }).mainModule
    process.argv[1] = argv as string
    ;(process as unknown as { mainModule?: Mod | undefined }).mainModule = mainModule
    return { mainModule: loaded, error }
  }

  it('loads the entry as the main module: its id is ".", it has no parent, and require.main and process.mainModule are it', () => {
    both({ 'entry.js': 'exports.probe = [module.id, module.parent, require.main === module, process.mainModule === module, module.loaded]' })
    const { mainModule, error } = runMain(`${VIRTUAL_ROOT}/entry.js`)
    expect(error).toBeUndefined()
    expect(mainModule?.id).toBe('.')
    expect(mainModule?.filename).toBe(`${VIRTUAL_ROOT}/entry.js`)
    expect(mainModule?.exports).toEqual({ probe: ['.', null, true, true, false] })
  })

  it('takes process.argv[1] when it is given no entry, and has Node\'s length', () => {
    both({ 'entry.js': 'exports.ran = true' })
    const { mainModule } = runMain(undefined, `${VIRTUAL_ROOT}/entry.js`)
    expect(mainModule?.exports).toEqual({ ran: true })
    expect(shimClass.runMain.length).toBe(nodeClass.runMain.length)
  })

  it('throws MODULE_NOT_FOUND for a missing entry', () => {
    both({})
    const { error } = runMain(`${VIRTUAL_ROOT}/nonesuch.js`)
    expect(error).toMatchObject({ code: 'MODULE_NOT_FOUND', message: `Cannot find module '${VIRTUAL_ROOT}/nonesuch.js'` })
  })

  it('runs an ES module entry after it returns, by its extension or by its package, with import.meta.main true, and a .cjs entry in one at once', async () => {
    await import('../module-import.js')
    const entry = 'globalThis.__ran = [...(globalThis.__ran ?? []), [import.meta.main, import.meta.filename.split("/").pop(), (await import("./dep.mjs")).main]]'
    const dep = 'export const main = import.meta.main'
    both({ 'esm.mjs': entry, 'dep.mjs': dep, 'pkg/package.json': '{"type":"module"}', 'pkg/main.js': entry, 'pkg/dep.mjs': dep, 'pkg/main.cjs': 'exports.ran = true', 'pkg/bin': 'await null; export {}; globalThis.__ran.push("bin")' })
    const ran = (): unknown[] => (globalThis as unknown as { __ran?: unknown[] }).__ran ?? []
    try {
      for (const [count, name] of ['esm.mjs', 'pkg/main.js'].entries()) {
        expect(runMain(`${VIRTUAL_ROOT}/${name}`).error, name).toBeUndefined()
        expect(ran(), name).toHaveLength(count)
        // The first run loads every builtin the loader serves, which takes seconds on a busy machine.
        await vi.waitFor(() => { expect(ran(), name).toHaveLength(count + 1) }, { timeout: 30_000 })
      }
      expect(ran()).toEqual([[true, 'esm.mjs', false], [true, 'main.js', false]])
      // A file with no extension in a module package is one too, a top-level await and all.
      expect(runMain(`${VIRTUAL_ROOT}/pkg/bin`).error).toBeUndefined()
      await vi.waitFor(() => { expect(ran()[2]).toBe('bin') }, { timeout: 30_000 })
    } finally {
      delete (globalThis as unknown as { __ran?: unknown }).__ran
    }
    expect(runMain(`${VIRTUAL_ROOT}/pkg/main.cjs`).mainModule?.exports).toEqual({ ran: true })
 }, 90_000)
})
