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

  it.each([['plain', {}], ['minified', { minify: true }], ['lowered to ES2015', { target: 'es2015' }]])('answers as Node does, %s', async (_name, options) => {
    await bundle(dir, 'entry.mjs', options)
    expect(run(join(dir, 'out.mjs'))).toEqual(node())
  }, 120_000)
})
