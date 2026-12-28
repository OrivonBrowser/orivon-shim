// Run-time `import()` beside Node's: what a specifier resolves to, what each kind of module gives, the order modules
// evaluate in, and the error each refusal is.

import { describe, expect, it, vi } from 'vitest'
import { importInShim, importSides } from '../../tests/support/import-sides.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { importFromBundle } from '../module-import.js'

const { compare } = importSides()

/** A scenario step: what an import gave, or the error it was refused with. */
const SHOW = `const show = async (specifier, options) => {
  try {
    const m = await imp(specifier, options)
    return { keys: Object.keys(m), default: typeof m.default === 'function' ? 'fn ' + m.default.name : m.default }
  } catch (error) {
    return { name: error.constructor.name, code: error.code, message: error.message }
  }
}`

describe('what a specifier gives', () => {
  it('reads each format, and refuses what Node refuses with its words', async () => {
    await compare({
      files: {
        'c.cjs': 'exports.x = 1; exports.y = 2',
        'd.json': '{"k":1}',
        'e.mjs': 'export const v = 1; export default function () {}; export class K {}',
        'x.txt': 'a',
        'ty.ts': 'export const q: number = 3',
        'det.js': 'export const z = 1',
        'plain.js': 'module.exports = 7',
        'typed/package.json': '{"type":"module"}',
        'typed/a.js': 'export default "typed"',
        'node_modules/cj/package.json': '{"name":"cj","main":"i.js"}',
        'node_modules/cj/i.js': 'exports.a = 1; exports.b = 2',
        'node_modules/es/package.json': '{"name":"es","type":"module","exports":{".":{"import":"./i.js","require":"./no.cjs"},"./sub/*":"./sub/*.js"}}',
        'node_modules/es/i.js': 'export const here = true',
        'node_modules/es/sub/one.js': 'export default 1',
        'from.mjs': `import cj from 'cj'; import { here } from 'es'; import one from 'es/sub/one'; export default [cj, here, one]`
      },
      body: `${SHOW}
        const out = []
        for (const name of ['c.cjs', 'e.mjs', 'ty.ts', 'det.js', 'plain.js', 'typed/a.js', 'from.mjs', 'd.json', 'x.txt', 'nothing.mjs', 'typed', 'e.mjs?again']) out.push(await show(at(name)))
        out.push(await show(at('d.json'), { with: { type: 'json' } }))
        out.push(await show(at('e.mjs'), { with: { type: 'json' } }))
        out.push(await show(at('d.json'), { with: { other: '1' } }))
        for (const name of ['data:text/javascript,export default 5', 'data:text/plain,1', 'data:application/json,{}', 'node:nothing', 'ftp://x/y']) out.push(await show(name))
        out.push(await show('data:application/json,[1]', { with: { type: 'json' } }))
        return out`
    })
  })

  it('gives a builtin with its names, and the instance require() gives', async () => {
    await compare({
      files: { 'one.mjs': "import path, { join } from 'node:path'; import fs from 'fs'; export default [typeof path.join, typeof join, typeof fs.readFile]" },
      body: `const m = await imp('node:path')
        const again = await imp('path')
        return [m === again, typeof m.join, m.default.join === m.join, (await imp(at('one.mjs'))).default]`
    })
  })

  it('has the meta of its file', async () => {
    await compare({
      files: {
        'meta.mjs': "export default [import.meta.url, import.meta.filename, import.meta.dirname, import.meta.main, import.meta.resolve('./other.mjs'), import.meta.resolve('node:fs'), Object.keys(import.meta).sort()]",
        'other.mjs': ''
      },
      body: "return (await imp(at('meta.mjs'))).default"
    })
  })
})

describe('linking and evaluation', () => {
  it('keeps bindings live, and reads them through a re-export, a star and a shorthand', async () => {
    await compare({
      files: {
        'count.mjs': 'export let n = 0; export function up () { n += 1 }\nexport let other = "o"',
        'mid.mjs': "export * from './count.mjs'; export { n as renamed } from './count.mjs'; export * as all from './count.mjs'; import { up } from './count.mjs'; export { up as again }",
        'main.mjs': `import { n, up, renamed, again, all } from './mid.mjs'
import * as ns from './mid.mjs'
const before = [n, renamed]
up()
again()
const object = { n, renamed, [n]: n }
function local (n) { return n }
{ const up = 1; before.push(up) }
for (const renamed of [9]) before.push(renamed)
export default [before, n, renamed, object, all.n, local(5), Object.keys(ns), \`\${n}\`, typeof up]
let threw
try { again = 1 } catch (error) { threw = error.constructor.name }
export { threw }`
      },
      body: "const m = await imp(at('main.mjs')); return [m.default, m.threw]"
    })
  })

  it('hoists functions through a cycle and leaves a binding not yet made in its dead zone', async () => {
    await compare({
      files: {
        'a.mjs': "import { g, seen } from './b.mjs'; export function f () { return 'f' } export const A = 'A'; export const r = [g(), seen]; export default function () {}",
        'b.mjs': "import last, { f, A } from './a.mjs'; export function g () { return f() } export let seen; try { A } catch (error) { seen = error.constructor.name + ': ' + error.message } export const hoisted = typeof last + ' ' + last.name"
      },
      body: "return [(await imp(at('a.mjs'))).r, (await imp(at('b.mjs'))).hoisted]"
    })
  })

  it('evaluates in Node order, a top-level await and its siblings included', async () => {
    await compare({
      files: {
        't1.mjs': "(globalThis.order ??= []).push('t1 starts'); await new Promise((resolve) => setTimeout(resolve, 5)); globalThis.order.push('t1 ends')",
        't2.mjs': "(globalThis.order ??= []).push('t2')",
        'leaf.mjs': "globalThis.order.push('leaf')",
        't3.mjs': "import './leaf.mjs'; globalThis.order.push('t3')",
        't0.mjs': "import './t1.mjs'; import './t2.mjs'; import './t3.mjs'; globalThis.order.push('t0')"
      },
      body: "globalThis.order = []; await Promise.all([imp(at('t0.mjs')), imp(at('t0.mjs'))]); return globalThis.order"
    })
  })

  it('keeps a module that threw failed with the same error, and refuses a name nothing exports before any runs', async () => {
    await compare({
      files: {
        'bad.mjs': "globalThis.runs = (globalThis.runs ?? 0) + 1; throw new Error('boom')",
        'uses.mjs': "import './bad.mjs'",
        'side.mjs': "globalThis.ran = true; export const a = 1",
        'c.cjs': 'exports.a = 1',
        'miss.mjs': "import './side.mjs'; import { nope } from './side.mjs'",
        'misscjs.mjs': "import { nope } from './c.cjs'",
        'twice1.mjs': 'export const same = 1',
        'twice2.mjs': 'export const same = 2',
        'stars.mjs': "export * from './twice1.mjs'; export * from './twice2.mjs'",
        'syntax.mjs': 'export const = 1',
        'later.mjs': "export default await Promise.reject(new TypeError('late'))"
      },
      body: `globalThis.runs = 0; globalThis.ran = false
        const caught = async (name) => { try { await imp(at(name)) } catch (error) { return error } }
        const first = await caught('bad.mjs')
        const second = await caught('bad.mjs')
        const third = await caught('uses.mjs')
        const miss = await caught('miss.mjs')
        const late = await caught('later.mjs')
        return [first === second, first === third, globalThis.runs, miss.constructor.name, miss.message, globalThis.ran,
          (await caught('misscjs.mjs')).message, Object.keys(await imp(at('stars.mjs'))), (await caught('syntax.mjs')).constructor.name, late.message]`
    })
  })

  it('imports from a module and from a CommonJS file it required, with import() inside each', async () => {
    await compare({
      files: {
        'in.mjs': "export default 'in'",
        'dyn.mjs': "export default async (name) => (await import(name)).default",
        'dyn.cjs': "module.exports = async (name) => (await import(name)).default"
      },
      body: `const esm = (await imp(at('dyn.mjs'))).default
        const cjs = (await imp(at('dyn.cjs'))).default
        return [await esm('./in.mjs'), await cjs('./in.mjs'), await esm(at('in.mjs'))]`
    })
  })

  it('runs a file with no extension as what its package or its text says, and refuses ES syntax in a CommonJS package', async () => {
    await compare({
      files: {
        'typed/package.json': '{"type":"module"}',
        'typed/cli': "globalThis.ran = [...(globalThis.ran ?? []), 'typed']; export const value = 42",
        'typed/uses.mjs': "import './cli'; import { value } from './cli'; export default value",
        'typed/wait': "await null; export default 'waited'",
        'bare/package.json': '{}',
        'bare/cli': "globalThis.ran = [...(globalThis.ran ?? []), 'bare']; export const value = 7",
        'bare/plain': 'module.exports = 3',
        'old/package.json': '{"type":"commonjs"}',
        'old/esm.js': 'export const value = 1'
      },
      body: `${SHOW}
        globalThis.ran = []
        const out = []
        for (const name of ['typed/cli', 'typed/uses.mjs', 'typed/wait', 'bare/cli', 'bare/plain']) out.push(await show(at(name)))
        out.push((await show(at('old/esm.js'))).name, globalThis.ran)
        return out`
    })
  })

  it('gives one export for a binding that two `export *` paths reach', async () => {
    await compare({
      files: {
        'one.mjs': "export * from 'node:path'", 'two.mjs': "export * from 'node:path'",
        'both.mjs': "export * from './one.mjs'; export * from './two.mjs'",
        'c.cjs': 'exports.x = 1',
        'shared.mjs': "export { join } from 'node:path'; export { default as given } from './c.cjs'; export * as all from './c.cjs'; import { x } from './c.cjs'; export { x }",
        'a.mjs': "export * from './shared.mjs'", 'b.mjs': "export * from './shared.mjs'",
        'index.mjs': "export * from './a.mjs'; export * from './b.mjs'",
        'use.mjs': "import { join, x } from './index.mjs'; import { dirname } from './both.mjs'; export default [typeof join, typeof dirname, x]",
        'req.cjs': "module.exports = () => Object.keys(require('./index.mjs'))"
      },
      body: "return [Object.keys(await imp(at('both.mjs'))), Object.keys(await imp(at('index.mjs'))), (await imp(at('use.mjs'))).default, (await imp(at('req.cjs'))).default()]"
    })
  })

  it('has one instance of a module that require() asks for while import() is still loading it', async () => {
    const steps = 60
    await compare({
      files: {
        'req.cjs': 'module.exports = (name) => require(name)',
        ...Object.fromEntries(Array.from({ length: steps }, (_, step) => [`s${step}.mjs`, `globalThis.runs[${step}] = (globalThis.runs[${step}] ?? 0) + 1; export const made = {}`]))
      },
      body: `const load = (await imp(at('req.cjs'))).default
        globalThis.runs = []
        const same = []
        for (let step = 0; step < ${steps}; step += 1) {
          const pending = imp(at('s' + step + '.mjs'))
          // Microtasks first, then whole turns, so the read ends somewhere among the steps.
          for (let i = 0; i < Math.min(step, 40); i += 1) await null
          for (let i = 40; i < step; i += 1) await new Promise((resolve) => setImmediate(resolve))
          let given
          try { given = load('./s' + step + '.mjs') } catch {}
          const imported = await pending
          same.push(given === undefined || given.made === imported.made)
        }
        return [globalThis.runs, same]`
    })
  })

  it('links a WebAssembly module', async () => {
    // (module (import "./given.mjs" "n" (func (result i32))) (func (export "twice") (result i32) call 0 call 0 i32.add))
    const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 2, 17, 1, 11, 46, 47, 103, 105, 118, 101, 110, 46, 109, 106, 115, 1, 110, 0, 0, 3, 2, 1, 0, 7, 9, 1, 5, 116, 119, 105, 99, 101, 0, 1, 10, 9, 1, 7, 0, 16, 0, 16, 0, 106, 11])
    await compare({
      files: { 'w.wasm': wasm, 'given.mjs': 'export function n () { return 21 }' },
      body: "const m = await imp(at('w.wasm')); return [Object.keys(m), m.twice()]"
    })
  })
})

describe('require() of an ES module', () => {
  it('gives what Node gives: the namespace, with its mark on a default export, and refuses a top-level await', async () => {
    await compare({
      files: {
        'a.mjs': 'export default 1; export const b = 2',
        'c.mjs': 'export const b = 2; export * from "./deep.mjs"',
        'deep.mjs': 'export const deep = true',
        'named.mjs': 'const value = { k: 1 }; export { value as "module.exports" }',
        'slow.mjs': 'await null',
        'bad.mjs': 'throw new Error("bad")',
        'typed/package.json': '{"type":"module"}',
        'typed/a.js': 'export const typed = 1',
        'found.js': 'export const found = 1',
        'main.cjs': `module.exports = () => {
          const out = []
          for (const name of ['./a.mjs', './c.mjs', './named.mjs', './typed/a.js', './found.js']) {
            const value = require(name)
            out.push([Object.keys(value), JSON.stringify(value), require(name) === value])
          }
          for (const name of ['./slow.mjs', './bad.mjs']) {
            try { require(name) } catch (error) { out.push([error.code, error.message.split('\\n')[0]]) }
          }
          return out
        }`
      },
      body: "const main = (await imp(at('main.cjs'))).default; return [main(), (await imp(at('a.mjs'))).b]"
    })
  })
})

describe('what stays the engine\'s', () => {
  it('passes a relative specifier and an https URL to the engine\'s own import()', async () => {
    for (const specifier of ['./chunk.js', '../x.js', 'https://site.example/x.js']) {
      await expect(importInShim(specifier)).rejects.toMatchObject({ code: 'ENGINE', message: `engine: ${specifier}` })
    }
  })

  it('tries the engine for a path or a bare name that is none of the app\'s files, and reports Node\'s error when it fails too', async () => {
    // A page's working folder is the app's, not the one the tests run in.
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(VIRTUAL_ROOT)
    try {
      for (const specifier of ['/assets/x.js', 'from-an-import-map']) await expect(importInShim(specifier)).rejects.toMatchObject({ code: 'ERR_MODULE_NOT_FOUND' })
    } finally {
      cwd.mockRestore()
    }
  })
})

describe('a scheme the loader does not serve', () => {
  it('is left to the engine\'s own import(), from the bundle', async () => {
    const asked: string[] = []
    const native = async (specifier: string): Promise<unknown> => { asked.push(specifier); return { default: 'the engine' } }
    for (const specifier of ['ipfs://bafy/x.js', 'web3://name.eth/x.js']) await expect(importFromBundle(native, specifier)).resolves.toEqual({ default: 'the engine' })
    expect(asked).toEqual(['ipfs://bafy/x.js', 'web3://name.eth/x.js'])
  })
})

describe('an import() on its way', () => {
  it('holds a forked child until its refusal has been heard', async () => {
    const held = Symbol.for('orivon.worker.fork-liveness')
    let refs = 0
    ;(globalThis as Record<symbol, unknown>)[held] = { ref: () => { refs += 1 }, unref: () => { refs -= 1 } }
    try {
      let refuse!: (error: Error) => void
      const loading = importFromBundle(async () => await new Promise((_resolve, reject) => { refuse = reject }), './nothing.js')
      const refused = expect(loading).rejects.toThrow('not there')
      expect(refs).toBe(1)
      refuse(new Error('not there'))
      await refused
      expect(refs).toBe(1)
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      expect(refs).toBe(0)
    } finally {
      delete (globalThis as Record<symbol, unknown>)[held]
    }
  })
})

describe('register with a module already registered, and with a port', () => {
  it('runs initialize of the one instance again, and gives it data the engine cannot transfer', async () => {
    await compare({
      files: { 'twice.mjs': 'let runs = 0\nexport async function initialize (data) { runs += 1; data.port.postMessage(runs) }' },
      body: `const { MessageChannel } = await imp('node:worker_threads')
        const seen = []
        const ports = []
        for (let i = 0; i < 2; i++) {
          const { port1, port2 } = new MessageChannel()
          ports.push(port1)
          port1.on('message', (run) => { seen.push(run) })
          register(at('twice.mjs'), { data: { port: port2 }, transferList: [port2] })
        }
        await imp('node:os')
        while (seen.length < 2) await new Promise((resolve) => setTimeout(resolve, 5))
        for (const port of ports) port.close()
        return seen.sort()`
    })
  })
})
