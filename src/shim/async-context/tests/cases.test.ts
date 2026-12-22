// The programs of fixtures/cases.mjs, run in Node as they are and as the plugin builds them, one named case for each way
// a rewritten function could do something else. context-wide-fuzz.test.ts asks the same of random programs.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { bundle, drop, folder, run } from './support.js'

const CASES = fileURLToPath(new URL('./fixtures/cases.mjs', import.meta.url))
const ENTRY = `import cases from './cases.mjs'
const out = {}
for (const name in cases) out[name] = await cases[name]().catch((error) => 'threw ' + error)
console.log(JSON.stringify(out))
`

describe('a rewritten program does what it does in Node', () => {
  // A copy: the plugin's pass leaves this package's own files alone, and these are one app's.
  const dir = folder({ 'entry.mjs': ENTRY, 'cases.mjs': readFileSync(CASES, 'utf8'), 'given.mjs': "export default 'given'\n" })
  afterAll(() => { drop(dir) })

  it.each([['plain', {}], ['minified', { minify: true, keepNames: true }]])('%s', async (_name, options) => {
    const node = run(join(dir, 'entry.mjs'))
    expect(JSON.stringify(node)).not.toContain('threw')
    await bundle(dir, 'entry.mjs', { external: ['not-installed-anywhere'], ...options })
    expect(run(join(dir, 'out.mjs'))).toEqual(node)
  }, 120_000)
})
