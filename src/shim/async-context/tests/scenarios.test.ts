// The store at every point Node carries it, and the order of microtasks, beside Node 24.11.1.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { bundle, drop, folder, run } from './support.js'

const SCENARIOS = fileURLToPath(new URL('./fixtures/scenarios.mjs', import.meta.url))
const ENTRY = `import { AsyncLocalStorage } from 'async_hooks'
import program from './scenarios.mjs'
program(AsyncLocalStorage).then((log) => console.log(JSON.stringify(log)))
`

describe('AsyncLocalStorage in a bundle, at every point Node carries it', () => {
  // A copy: the plugin's pass leaves this package's own files alone, and these are one app's.
  const dir = folder({ 'entry.mjs': ENTRY, 'scenarios.mjs': readFileSync(SCENARIOS, 'utf8') })
  afterAll(() => { drop(dir) })
  const node = (): unknown => run(join(dir, 'entry.mjs'))

  // Minifying renames functions unless told not to, in any build; the scenarios log two names.
  it.each([['plain', {}], ['minified', { minify: true, keepNames: true }]])('answers as Node does, %s', async (_name, options) => {
    await bundle(dir, 'entry.mjs', options)
    expect(run(join(dir, 'out.mjs'))).toEqual(node())
  }, 120_000)

  // Below ES2018 the build rewrites async generators into functions of its own, whose yields keep the first caller's
  // store, and an async function is no longer one by its tag. Every other point is Node's.
  it('answers as Node does where the build lowers to ES2015, async generators apart', async () => {
    const GENERATORS = ['gen', 'gen return', 'gen.throw()', 'rejected yield', 'inner', 'source finally', 'order', 'kind']
    const rest = (log: unknown): unknown => Object.fromEntries(Object.entries(log as object).filter(([point]) => !GENERATORS.includes(point)))
    await bundle(dir, 'entry.mjs', { target: 'es2015' })
    expect(rest(run(join(dir, 'out.mjs')))).toEqual(rest(node()))
  }, 120_000)
})
