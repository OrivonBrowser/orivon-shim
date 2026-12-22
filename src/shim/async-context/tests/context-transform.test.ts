// The forms where the text the transform inserts meets another insertion or a shape of the source: each comes out as
// JavaScript the engine reads, with every line where it was.

import { parse } from 'acorn'
import { describe, expect, it } from 'vitest'
import { transform } from '../../bundler/context-transform.js'

const FORMS = [
  'async function * g () { yield; yield\n await 0 }',
  'async function * g () { f(yield); const a = [yield]; h(1, yield); return }',
  'async function * g () { yield * other(); yield * (await list) }',
  'const f = async () => (await x)',
  'const f = async () => ({ a: await x })',
  'const f = async x => await x, g = async () => (a(), b)',
  'async function f () { return await a, b }',
  'async function f () { if (x) await y; else await z }',
  'async function f () { outer: for (const n of m) for await (const v of s) continue outer }',
  'async function f () { for await (const v of (0, [1])) await v }',
  'async function f () {}',
  'async function f () { "use strict"; await 0 }'
]

describe('the rewritten forms', () => {
  it.each(FORMS)('%j parses and keeps its lines', (source) => {
    const made = transform(source, parse)?.code ?? source
    expect(() => parse(made, { ecmaVersion: 'latest', sourceType: 'script' })).not.toThrow()
    expect(made.split('\n')).toHaveLength(source.split('\n').length)
  })
})
