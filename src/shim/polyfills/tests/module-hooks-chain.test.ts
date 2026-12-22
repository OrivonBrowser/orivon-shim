// The resolve and load hooks of `module.registerHooks` through each side's own `require`: the same hooks, the same files, run
// by Node (`node:module`, real files in a temporary folder) and by the shim's loader (the same folder as the app's own fs).
// What each hook is called with, in what order, what it may answer and what its mistakes throw must be the same text.

import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import nodeModule, { createRequire as nodeCreateRequire, registerHooks as nodeRegisterHooks } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import shimModule, { createRequire as shimCreateRequire, registerHooks as shimRegisterHooks } from '../module.js'

interface Side {
  readonly name: string
  readonly root: string
  readonly registerHooks: (hooks: object) => { deregister: () => void }
  readonly createRequire: (filename: string) => NodeRequire
}

/** What a scenario is given: its side's own `registerHooks` and a `require` made from `<root>/main.js`, and the log it fills. */
interface Scenario {
  readonly register: Side['registerHooks']
  readonly require: NodeRequire
  readonly root: string
  readonly log: unknown[]
  /** Forgets every module of the folder, so the next `require` loads it again. */
  readonly forget: () => void
  readonly module: { _load: (request: string, parent: unknown, isMain: boolean) => unknown, createRequire: Side['createRequire'] }
}

const FILES: Record<string, string> = {
  'x.js': 'module.exports = { x: 1 }',
  'y.js': "module.exports = require('./x')",
  'c.cjs': 'module.exports = "cjs"',
  'data.json': '{"a": 1}',
  noext: 'module.exports = "noext"',
  'pkgc/package.json': '{"type":"commonjs"}',
  'pkgc/a.js': 'module.exports = "pkgc"',
  'nested/deep/b.js': 'module.exports = "deep"',
  'nested/package.json': '{"type":"commonjs"}',
  'esm.mjs': 'export default 1',
  'pkgm/package.json': '{"type":"module"}',
  'pkgm/a.js': 'export default 2'
}

/** The conditions the process was started with (`--conditions`, `-C`), which Node puts between its own and `module-sync`. */
function userConditions (): string[] {
  const words = [...process.execArgv, ...(process.env.NODE_OPTIONS ?? '').split(/\s+/)]
  const found: string[] = []
  words.forEach((word, index) => {
    if (word === '--conditions' || word === '-C') found.push(words[index + 1] ?? '')
    else if (word.startsWith('--conditions=')) found.push(word.slice('--conditions='.length))
  })
  return found
}

/** Text of a value for comparing, with the folder's name made one and the start-up conditions of this process taken out. */
const text = (value: unknown, root: string, startup: number): string => JSON.stringify(value, (_key, item: unknown) => {
  if (typeof item === 'bigint') return String(item)
  if (typeof item === 'undefined') return '<undefined>'
  if (item instanceof Error) return { name: item.name, code: (item as { code?: string }).code, message: item.message }
  if (Array.isArray(item) && item[0] === 'require' && item[1] === 'node' && item[2] === 'node-addons' && item.length === 4 + startup) return [...item.slice(0, 3), item[item.length - 1]]
  return item
}).replaceAll(root, '<root>')

/** What a value is, for a scenario whose answer is a whole module. */
const summary = (value: unknown): string => `${typeof value} of ${typeof value === 'object' || typeof value === 'function' ? Object.keys(value as object).length : 0} members`

/** The part of a URL or path after the folder. */
const inside = (given: { root: string }, name: string): string => name.replace(`file://${given.root}`, '').replace(given.root, '')

/** What a call answered or threw. */
function attempt (run: () => unknown): unknown {
  try {
    return { returned: run() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { threw: { name, code, message } }
  }
}

let disk: RealDiskFs
/** The folder's real path: Node names a file it loaded by its real path (a macOS temporary folder is a link, /var to /private/var). */
let root: string
beforeAll(async () => {
  disk = await createRealDiskFs()
  root = realpathSync(disk.root)
  for (const [name, content] of Object.entries(FILES)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), content)
  }
})
afterAll(async () => { await disk.cleanup() })
beforeEach(() => { vi.stubGlobal('orivon', disk.orivon) })

function sides (): Side[] {
  return [
    { name: 'node', root, registerHooks: nodeRegisterHooks as never, createRequire: nodeCreateRequire as never },
    { name: 'shim', root: VIRTUAL_ROOT, registerHooks: shimRegisterHooks as never, createRequire: shimCreateRequire as never }
  ]
}

/** Runs a scenario on both sides and returns each one's log and outcome, with the folder's name made one. */
function runBoth (scenario: (given: Scenario) => unknown): { node: string, shim: string } {
  const answers = sides().map((side) => {
    const log: unknown[] = []
    const require = side.createRequire(`${side.root}/main.js`)
    const forget = (): void => { for (const key of Object.keys(require.cache)) if (key.startsWith(side.root)) delete require.cache[key] }
    const given: Scenario = { register: side.registerHooks, require, root: side.root, log, forget, module: (side.name === 'node' ? nodeModule : shimModule) as unknown as Scenario['module'] }
    forget()
    let result: unknown
    try {
      result = attempt(() => scenario(given))
    } finally {
      forget()
    }
    return text({ log, result }, side.root, side.name === 'node' ? userConditions().length : 0)
  })
  return { node: answers[0] as string, shim: answers[1] as string }
}

/** Both sides, and they must have written the same thing; the scenario must also have written something. */
function same (scenario: (given: Scenario) => unknown): void {
  const { node, shim } = runBoth(scenario)
  expect(shim).toBe(node)
  expect(node.length).toBeGreaterThan(30)
}

const target = (given: Scenario, file: string): string => `file://${given.root}/${file}`

// On Windows the running Node's hooks are given `file:///C:/` URLs and Windows paths, which the shim's guest, a POSIX machine, never
// has: the comparison is made on Linux and macOS (module-sides.ts, `itBesideNode`).
describe.skipIf(process.platform === 'win32')('the hooks of registerHooks, through require', () => {
  it('see the request as written, the importer as a file URL, Node\'s conditions, and answer a null-prototype result', () => {
    same((given) => {
      const handle = given.register({
        resolve (specifier: string, context: object, next: (...args: unknown[]) => object) {
          given.log.push(['resolve', specifier, Object.keys(context), context, Object.getPrototypeOf(context).constructor.name, Object.isFrozen((context as { conditions: object }).conditions)])
          const result = next(specifier, context)
          given.log.push(['resolved', result, Object.getPrototypeOf(result) === null, Object.keys(result)])
          return result
        },
        load (url: string, context: object, next: (...args: unknown[]) => object) {
          given.log.push(['load', url, Object.keys(context), context, Object.getPrototypeOf(context).constructor.name])
          const result = next(url, context)
          given.log.push(['loaded', Object.keys(result), (result as { format?: string }).format, typeof (result as { source?: unknown }).source, (result as { shortCircuit?: unknown }).shortCircuit])
          return result
        }
      })
      try {
        for (const request of ['/x', '/data.json', '/c.cjs', '/noext', '/pkgc/a.js', '/nested/deep/b.js', '/y']) given.log.push(given.require(`${given.root}${request}`))
      } finally { handle.deregister() }
    })
  })

  // A load hook is not called for a builtin here (Node calls it with format `builtin`), so only a resolve hook is compared.
  it('a resolve hook sees a builtin as `node:<id>`, and may send a request to one', () => {
    same((given) => {
      const handle = given.register({
        resolve (specifier: string, context: object, next: (...args: unknown[]) => object) {
          given.log.push(['resolve', specifier, context])
          const result = next(specifier, context)
          given.log.push(['resolved', result])
          return result
        }
      })
      try {
        given.log.push(given.require('fs') !== undefined, given.require('node:path') !== undefined, given.require('path') !== undefined)
      } finally { handle.deregister() }
    })
  })

  it('run last-registered first, share one context into which a hook\'s own context is merged, and keep their chain through a registration', () => {
    same((given) => {
      const seen: unknown[] = given.log
      let previous: unknown
      const first = given.register({
        resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) { seen.push(['r1', specifier, (context as { conditions: unknown }).conditions, Object.keys(context)]); return next(specifier, context) },
        load (url: string, context: object, next: (...args: unknown[]) => unknown) { seen.push(['l1', inside(given, url), { ...context }]); return next(url, context) }
      })
      const second = given.register({
        resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) {
          seen.push(['r2', specifier, context === previous])
          previous = context
          return next(`${specifier}`, { extra: 1, conditions: ['changed'] })
        },
        load (url: string, context: object, next: (...args: unknown[]) => { format?: string }) {
          seen.push(['l2', { ...context }])
          const result = next(url, { format: 'commonjs', extra: 2 })
          seen.push(['l2 out', Object.keys(result), result.format])
          return result
        }
      })
      try {
        given.log.push(given.require(`${given.root}/x`))
        second.deregister()
        given.forget()
        given.log.push(given.require(`${given.root}/x`))
      } finally { first.deregister(); second.deregister() }
    })
  })

  it('may stop the chain by answering a module of their own, by the file or by any other name', () => {
    same((given) => {
      const handle = given.register({
        resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) {
          if (specifier === 'virtual:answer') return { url: 'virtual:answer', shortCircuit: true }
          if (specifier === 'relative-url') return { url: './x.js', shortCircuit: true }
          if (specifier === 'to-builtin') return { url: 'node:path', shortCircuit: true }
          if (specifier === 'to-file') return { url: target(given, 'c.cjs'), shortCircuit: true, format: 'commonjs' }
          return next(specifier, context)
        },
        load (url: string, context: object, next: (...args: unknown[]) => unknown) {
          if (url === 'virtual:answer') return { format: 'commonjs', source: 'module.exports = "virtual"', shortCircuit: true }
          if (url === './x.js') return { format: 'commonjs', source: 'module.exports = "relative"', shortCircuit: true }
          // Node also asks a load hook for a builtin, with format `builtin`; this loader does not (see the README).
          if (url.startsWith('node:')) return next(url, context)
          given.log.push(['load', inside(given, url), { ...context }])
          return next(url, context)
        }
      })
      try {
        for (const request of ['virtual:answer', 'relative-url', 'to-file']) given.log.push(attempt(() => given.require(request)))
        given.log.push(attempt(() => typeof (given.require('to-builtin') as { join: unknown }).join))
      } finally { handle.deregister() }
    })
  })

  describe('are held to what Node asks of them', () => {
    const RESOLVE_ANSWERS: Array<[string, (given: Scenario) => unknown]> = [
      ['an answer with no shortCircuit', () => ({ url: 'file:///x.js' })],
      ['a shortCircuit that is 0', () => ({ url: 'file:///x.js', shortCircuit: 0 })],
      ['a shortCircuit that is a string', (given) => ({ url: target(given, 'zz-not-there.js'), shortCircuit: 'yes' })],
      ['no answer', () => undefined],
      ['null', () => null],
      ['a string', () => 'abc'],
      ['a promise', () => Promise.resolve({ url: 'x', shortCircuit: true })],
      ['a url that is a number', () => ({ url: 5, shortCircuit: true })],
      ['a url that is a bigint', () => ({ url: 5n, shortCircuit: true })],
      ['a url that is a symbol', () => ({ url: Symbol('q'), shortCircuit: true })],
      ['a url that is a function', () => ({ url: function named () {}, shortCircuit: true })],
      ['a url that is an array', () => ({ url: [], shortCircuit: true })],
      ['a url that is a null-prototype object', () => ({ url: Object.create(null), shortCircuit: true })],
      ['no url', () => ({ shortCircuit: true })],
      ['a format that is a number', () => ({ url: 'node:path', format: 5, shortCircuit: true })],
      ['a format that is 0', () => ({ url: 'node:path', format: 0, shortCircuit: true })],
      ['importAttributes that is a string', () => ({ url: 'node:path', importAttributes: 'a', shortCircuit: true })],
      ['importAttributes that is null', () => ({ url: 'node:path', importAttributes: null, shortCircuit: true })]
    ]
    it.each(RESOLVE_ANSWERS)('a resolve hook answering %s', (_name, answer) => {
      same((given) => {
        const handle = given.register({ resolve: () => answer(given) })
        try { return summary(given.require('some-request')) } finally { handle.deregister() }
      })
    })

    const LOAD_ANSWERS: Array<[string, () => unknown]> = [
      ['an answer with no shortCircuit', () => ({ format: 'commonjs', source: 'module.exports = 1' })],
      ['no answer', () => undefined],
      ['a source that is a number', () => ({ format: 'commonjs', source: 5, shortCircuit: true })],
      ['no source', () => ({ format: 'commonjs', shortCircuit: true })],
      ['a null source for commonjs', () => ({ format: 'commonjs', source: null, shortCircuit: true })],
      ['a null source and no format', () => ({ source: null, shortCircuit: true })],
      ['a format that is a number', () => ({ format: 5, source: 'module.exports = 1', shortCircuit: true })],
      ['a source that is a Buffer', () => ({ format: 'commonjs', source: Buffer.from('module.exports = "buffer"'), shortCircuit: true })],
      ['a source that is a Uint8Array', () => ({ format: 'commonjs', source: new TextEncoder().encode('module.exports = "bytes"'), shortCircuit: true })],
      ['a source that is an ArrayBuffer', () => ({ format: 'commonjs', source: new TextEncoder().encode('module.exports = "buffer of bytes"').buffer, shortCircuit: true })],
      ['a source that is a DataView', () => ({ format: 'commonjs', source: new DataView(new TextEncoder().encode('module.exports = "view"').buffer), shortCircuit: true })],
      ['bytes and no format', () => ({ source: new TextEncoder().encode('module.exports = "no format"'), shortCircuit: true })],
      ['bytes with a byte-order mark', () => ({ format: 'commonjs', source: new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('module.exports = "bom"')]), shortCircuit: true })],
      ['JSON as the format of a JSON file', () => ({ format: 'json', source: '{"z": 9}', shortCircuit: true })],
      ['text of a format the loader does not know', () => ({ format: 'wasm', source: 'module.exports = "wasm"', shortCircuit: true })]
    ]
    it.each(LOAD_ANSWERS)('a load hook answering %s', (_name, answer) => {
      same((given) => {
        const handle = given.register({ load: answer })
        try { return [given.require(`${given.root}/x`), given.require(`${given.root}/data.json`)] } finally { handle.deregister() }
      })
    })

    it('an unknown format asked of nextLoad, and a builtin format for a file', () => {
      same((given) => {
        const handle = given.register({ load (url: string, _context: object, next: (...args: unknown[]) => unknown) { return next(url, { format: 'wasm' }) } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
      same((given) => {
        const handle = given.register({ load (url: string, _context: object, next: (...args: unknown[]) => unknown) { return next(url, { format: 'builtin' }) } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
    })

    it('a conditions that is not an array', () => {
      same((given) => {
        const handle = given.register({ resolve (specifier: string, _context: object, next: (...args: unknown[]) => unknown) { return next(specifier, { conditions: 'x' }) } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
    })

    it('a hook that throws', () => {
      same((given) => {
        const handle = given.register({ resolve () { throw new RangeError('boom') } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
    })

    // Only the hook's own call is compared: the error of the default resolve is the loader's, not the chain's.
    it('a name that is no builtin, in the form only a builtin has, is still shown to the hook first', () => {
      same((given) => {
        const handle = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) { given.log.push(['resolve', specifier]); return next(specifier, context) } })
        try { return given.require('node:nope') } catch { return 'threw' } finally { handle.deregister() }
      })
    })
  })

  describe('are called in the chain a request began with', () => {
    it('so a hook registered while it runs joins the next request, and one deregistered leaves after it', () => {
      same((given) => {
        let later: { deregister: () => void } | undefined
        const first = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) {
          given.log.push('a')
          later ??= given.register({ resolve (s: string, c: object, n: (...args: unknown[]) => unknown) { given.log.push('b'); return n(s, c) } })
          return next(specifier, context)
        } })
        try {
          given.require(`${given.root}/x`)
          given.log.push('--')
          given.forget()
          given.require(`${given.root}/x`)
        } finally { first.deregister(); later?.deregister() }
      })
      same((given) => {
        const a = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) { given.log.push('a'); return next(specifier, context) } })
        const b = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) { given.log.push('b'); a.deregister(); return next(specifier, context) } })
        try {
          given.require(`${given.root}/x`)
          given.log.push('--')
          given.forget()
          given.require(`${given.root}/x`)
        } finally { a.deregister(); b.deregister() }
      })
    })

    it('with `this` as a plain call gives it, `next` as a function of two arguments, and a hook object registered twice run twice', () => {
      same((given) => {
        const hooks = { resolve (this: unknown, specifier: string, context: object, next: (...args: unknown[]) => unknown) { given.log.push([this === undefined, this === globalThis, next.length, next.name, typeof next]); return next(specifier, context) } }
        const a = given.register(hooks)
        const b = given.register(hooks)
        try { given.require(`${given.root}/x`) } finally { a.deregister(); b.deregister() }
      })
    })

    it('with a hook that requires a module itself while it runs', () => {
      same((given) => {
        const handle = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) {
          given.log.push(['in', inside(given, specifier)])
          if (specifier.endsWith('/x')) given.log.push(given.require(`${given.root}/c.cjs`))
          return next(specifier, context)
        } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
    })

    it('with a load hook that changes the source, or reads another file, or asks for a file that is not there', () => {
      same((given) => {
        const handle = given.register({ load (url: string, context: object, next: (...args: unknown[]) => { source: string, shortCircuit?: boolean }) {
          const result = next(url, context)
          result.source = String(result.source).replace('1', '42')
          result.shortCircuit = true
          return result
        } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
      same((given) => {
        const handle = given.register({ load (url: string, context: object, next: (...args: unknown[]) => unknown) { return next(url.replace('x.js', 'c.cjs'), context) } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
      same((given) => {
        const handle = given.register({ load (url: string, context: object, next: (...args: unknown[]) => unknown) { return next(url.replace('x.js', 'zz.js'), context) } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
      same((given) => {
        const handle = given.register({ load (url: string, _context: object, next: (...args: unknown[]) => { format: string, source: unknown }) {
          const result = next(url, { format: 'json' })
          given.log.push([result.format, typeof result.source])
          return result
        } })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
    })
  })

  describe('see the importer of each way a require is made', () => {
    it('for a createRequire of a file, of a file URL, of a folder, and for a call of Module._load with no parent', () => {
      same((given) => {
        const handle = given.register({ resolve (specifier: string, context: { parentURL?: string }, next: (...args: unknown[]) => unknown) { given.log.push([inside(given, specifier), context.parentURL]); return next(specifier, context) } })
        try {
          given.log.push(given.module.createRequire(`${given.root}/sub/foo.js`)(`${given.root}/x`))
          given.forget()
          given.log.push(given.module.createRequire(new URL(`file://${given.root}/dir/foo.js`) as never)(`${given.root}/x`))
          given.forget()
          given.log.push(given.module._load(`${given.root}/x`, null, false))
          given.forget()
          given.log.push(given.module._load(`${given.root}/x`, undefined, false))
        } finally { handle.deregister() }
      })
    })

    it('but not for require.resolve, which asks Module._resolveFilename and no hook', () => {
      same((given) => {
        const handle = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) { given.log.push('called'); return next(specifier, context) } })
        try { return given.require.resolve(`${given.root}/x`) } finally { handle.deregister() }
      })
    })
  })

  describe('see the format of a file as Node\'s extension handlers give it', () => {
    it('from its extension and the type of its package', () => {
      same((given) => {
        const handle = given.register({ load (url: string, context: { format?: string }, next: (...args: unknown[]) => { format?: string }) {
          const result = next(url, context)
          given.log.push([inside(given, url), context.format, result.format])
          return result
        } })
        try { for (const file of ['c.cjs', 'data.json', 'x.js', 'noext', 'pkgc/a.js', 'nested/deep/b.js']) given.log.push(given.require(`${given.root}/${file}`)) } finally { handle.deregister() }
      })
    })

    it('module for a .mjs file and for a .js file of a package of type module, which a hook may answer as commonjs', () => {
      same((given) => {
        const handle = given.register({ load (url: string, context: { format?: string }, next: (...args: unknown[]) => { format?: string } ) {
          const result = next(url, context)
          given.log.push([inside(given, url), context.format, result.format])
          return context.format === 'module' ? { format: 'commonjs', source: `module.exports = ${JSON.stringify(inside(given, url))}`, shortCircuit: true } : result
        } })
        try { for (const file of ['esm.mjs', 'pkgm/a.js']) given.log.push(given.require(`${given.root}/${file}`)) } finally { handle.deregister() }
      })
    })

    it('from what a resolve hook says, which a load hook is then told', () => {
      same((given) => {
        const handle = given.register({
          resolve (specifier: string, context: object, next: (...args: unknown[]) => object) { return specifier.endsWith('/x') ? { ...next(specifier, context), format: 'commonjs', shortCircuit: true } : next(specifier, context) },
          load (url: string, context: { format?: string }, next: (...args: unknown[]) => unknown) { given.log.push([inside(given, url), context.format]); return next(url, context) }
        })
        try { return given.require(`${given.root}/x`) } finally { handle.deregister() }
      })
    })
  })

  describe('are not called when there is nothing to call', () => {
    it('after the last is deregistered, and for a module already in the cache', () => {
      same((given) => {
        const handle = given.register({ resolve (specifier: string, context: object, next: (...args: unknown[]) => unknown) { given.log.push('resolve'); return next(specifier, context) } })
        given.log.push(given.require(`${given.root}/x`))
        handle.deregister()
        given.forget()
        given.log.push(given.require(`${given.root}/x`))
      })
    })
  })
})
