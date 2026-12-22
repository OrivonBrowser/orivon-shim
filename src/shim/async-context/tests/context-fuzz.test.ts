// 500 random programs: the whole ordered trace of each equals Node's, so the store is Node's at every point and no
// microtask is added or moved, and a message callback that belongs to nobody sees no store.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { program } from './fixtures/programs.mjs'
import { bundle, drop, folder, run } from './support.js'

// Copied beside the program: an `import` of an absolute Windows path is no address Node reads.
const HARNESS = readFileSync(new URL('./fixtures/fuzz-harness.mjs', import.meta.url), 'utf8')
const SEEDS = 500

const programs = Array.from({ length: SEEDS }, (_, i) => `function (als, P, V, macro, T) {\n return (function(){let N=0;${program(i + 1)}})()\n}`)
const FILES = {
  'programs.js': `export default [\n${programs.join(',\n')}\n]\n`,
  'entry.mjs': `import { AsyncLocalStorage } from 'async_hooks'
import { traces } from './harness.mjs'
import programs from './programs.js'
traces(AsyncLocalStorage, programs).then((all) => { process.stdout.write(JSON.stringify(all), () => process.exit(0)) })
`,
  'package.json': '{ "type": "module" }',
  'harness.mjs': HARNESS
}

describe(`AsyncLocalStorage over ${SEEDS} random programs`, () => {
  const dir = folder(FILES)
  afterAll(() => { drop(dir) })

  it('traces what Node traces', async () => {
    await bundle(dir, 'entry.mjs')
    const node = run(join(dir, 'entry.mjs')) as Array<[string, number, boolean]>
    const shim = run(join(dir, 'out.mjs')) as Array<[string, number, boolean]>
    expect(node).toHaveLength(SEEDS)
    expect(shim.map((one, i) => one[0] === node[i]![0] && one[2] === node[i]![2] ? '' : `seed ${i + 1}`).filter(Boolean)).toEqual([])
    expect(shim.reduce((sum, one) => sum + one[1], 0)).toBe(0)
  }, 120_000)
})
