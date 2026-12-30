// Rewriting a module of very many types: in proportion to them, not to their square.

import { describe, expect, it } from 'vitest'
import { allowCallCasts, CASTS_LINES } from '../call-casts.js'
import { manyTypes } from './support/many-types.js'

describe('a module of 1,000 types', () => {
  const bytes = manyTypes(1000)

  // 0.7 s on a machine of its own, and 5.7 s on four cores that ran five times as much: by their square it takes minutes.
  it('is rewritten in seconds and grows by under 2 MB', () => {
    const started = performance.now()
    const rewritten = allowCallCasts(bytes)
    expect(performance.now() - started).toBeLessThan(15_000)
    expect(rewritten.length - bytes.length).toBeLessThan(2 * 1024 * 1024)
    expect(WebAssembly.validate(rewritten as Uint8Array<ArrayBuffer>)).toBe(true)
  }, 120_000)

  it('keeps the lines it may print as pairs of type numbers', async () => {
    const module = await WebAssembly.compile(allowCallCasts(bytes) as Uint8Array<ArrayBuffer>)
    const [section] = WebAssembly.Module.customSections(module, CASTS_LINES)
    const said = JSON.parse(new TextDecoder().decode(section)) as { types: unknown[], pairs: number[] }
    expect(said.pairs.every((number) => number < said.types.length)).toBe(true)
  }, 120_000)
})
