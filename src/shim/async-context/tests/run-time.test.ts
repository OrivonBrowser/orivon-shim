// Text no build reads, held to Node: what `require`, `import()`, `Module.prototype._compile` and `vm` run carries the
// store across an `await` as the same files do in Node. The awaits are in the loaded files, since the scenario's own
// body is evaluated by the harness with `new Function`, which nothing rewrites.

import { describe, expect, it } from 'vitest'
import { importSides } from '../../tests/support/import-sides.js'
import { carried } from '../run-time.js'

const { compare } = importSides()

/** A CommonJS file that reads the store before and after awaits, in each way a function can suspend. */
const READS = `const { AsyncLocalStorage } = require('async_hooks')
const als = new AsyncLocalStorage()
const tick = () => new Promise((resolve) => setTimeout(resolve, 1))
exports.als = als
exports.reads = () => als.run('A', async () => {
  const seen = []
  await 0; seen.push(als.getStore())
  await tick(); seen.push(als.getStore())
  try { await Promise.reject(1) } catch { seen.push(als.getStore()) }
  for await (const v of [1]) seen.push(als.getStore())
  await (async () => { await tick(); seen.push(als.getStore()) })()
  seen.push(await ({ then (resolve) { resolve(als.getStore()) } }))
  return seen
})`

describe('a file loaded at run time', () => {
  it('keeps the store across its awaits, from require, import() and Module._compile', { timeout: 60_000 }, async () => {
    await compare({
      files: {
        'reads.cjs': READS,
        'esm.mjs': `import { AsyncLocalStorage } from 'node:async_hooks'
          const als = new AsyncLocalStorage()
          export const read = () => als.run('E', async () => { await 0; const a = als.getStore(); await new Promise((r) => setTimeout(r, 1)); return [a, als.getStore()] })
          export const atTopLevel = await (await als.run('T', async () => { await 0; return als.getStore() }))`,
        'main.mjs': `import { createRequire, Module } from 'node:module'
          const require = createRequire(import.meta.url)
          export default async () => {
            const made = new Module('/x/made.js')
            made._compile(${JSON.stringify(READS)}.replace("require('async_hooks')", "require('node:async_hooks')"), '/x/made.js')
            return [await require('./reads.cjs').reads(), await made.exports.reads(), await (await import('./esm.mjs')).read(), (await import('./esm.mjs')).atTopLevel]
          }`
      },
      body: 'return await (await imp(at(\'main.mjs\'))).default()'
    })
  })

  it('keeps it in vm scripts, compiled functions and a context\'s own code', { timeout: 60_000 }, async () => {
    await compare({
      files: {
        'main.mjs': `import vm from 'node:vm'
          import { AsyncLocalStorage } from 'node:async_hooks'
          const als = new AsyncLocalStorage()
          const text = '(async () => { await 0; const a = als.getStore(); await new Promise((r) => setTimeout(r, 1)); return [a, als.getStore()] })()'
          export default async () => {
            globalThis.als = als
            const out = []
            out.push(await als.run('this', () => vm.runInThisContext(text)))
            out.push(await als.run('script', () => new vm.Script(text).runInThisContext()))
            const fn = vm.compileFunction('return (async () => { await 0; return als.getStore() })()', ['als'])
            out.push(await als.run('compiled', () => fn(als)))
            const context = vm.createContext({ als, setTimeout })
            out.push(await als.run('context', () => vm.runInContext(text, context)))
            out.push(await als.run('declared', () => vm.runInContext('async function f () { await 0; return als.getStore() }\\nf()', context)))
            out.push(await als.run('function', () => vm.runInContext("new Function('return (async () => { await 0; return als.getStore() })()')()", context)))
            out.push(await als.run('new Promise', () => vm.runInThisContext('new Promise((resolve) => resolve({ then (r) { r(als.getStore()) } }))')))
            delete globalThis.als
            return out
          }`
      },
      body: 'return await (await imp(at(\'main.mjs\'))).default()'
    })
  })

  it('is left as it was where there is nothing to carry, or where it cannot be read', () => {
    for (const text of ['var a = 1', 'const asynchronous = () => 1', 'async function (', 'await ('] ) expect(carried(text)).toBe(text)
  })
})
