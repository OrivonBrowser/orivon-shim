// Random programs over every form an async function can take, with iterators, thenables and generators that misbehave:
// each does what it does as it was written, turn by turn, and sees the store Node gives it at every point.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'acorn'
import { afterAll, describe, expect, it } from 'vitest'
import { transform } from '../../bundler/context-transform.js'
import { firstDifference } from './fixtures/wide-harness.mjs'
import { program } from './fixtures/wide-programs.mjs'
import { bundle, drop, folder, run } from './support.js'

// Copied beside the program: an `import` of an absolute Windows path is no address Node reads.
const HARNESS = readFileSync(new URL('./fixtures/wide-harness.mjs', import.meta.url), 'utf8')
const SEEDS = 400

/** One in a hundred comes out as something no engine reads. */
const reads = (text: string): boolean => {
  try {
    parse(text, { ecmaVersion: 'latest', allowReturnOutsideFunction: true })
    return true
  } catch {
    return false
  }
}
const written = Array.from({ length: SEEDS }, (_, i) => program(i + 1)).filter(reads)
const entry = (texts: string): string => `import { AsyncLocalStorage } from 'node:async_hooks'
import { wideTraces } from './harness.mjs'
import texts from ${JSON.stringify(texts)}
process.on('uncaughtException', () => {})
wideTraces(AsyncLocalStorage, texts).then((all) => { process.stdout.write(JSON.stringify(all), () => process.exit(0)) })
`

describe(`${SEEDS} random programs over a wide grammar`, () => {
  const dir = folder({
    'harness.mjs': HARNESS,
    'written.mjs': `export default ${JSON.stringify(written)}\n`,
    'made.mjs': `export default ${JSON.stringify(written.map((text) => transform(text, parse)!.code))}\n`,
    'node.mjs': entry('./written.mjs'),
    'entry.mjs': entry('./made.mjs')
  })
  afterAll(() => { drop(dir) })

  it('do what they do in Node, with the store Node gives', async () => {
    expect(written.length).toBeGreaterThan(SEEDS * 0.95)
    // Its own text is on purpose not rewritten again: the harness counts turns with an await.
    await bundle(dir, 'entry.mjs', {}, { asyncContext: false })
    const node = run(join(dir, 'node.mjs')) as string[]
    const shim = run(join(dir, 'out.mjs')) as string[]
    expect(node.map((trace, i) => firstDifference(trace, shim[i]!)).filter((found) => found !== undefined)).toEqual([])
    expect(node.filter((trace) => trace.length > 200).length).toBeGreaterThan(SEEDS / 2)
  }, 120_000)
})
