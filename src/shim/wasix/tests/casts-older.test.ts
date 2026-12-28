// A program published already rewritten keeps the shape the host of that day gave it.

import { describe, expect, it } from 'vitest'
import { CASTS_HOOK, CASTS_LINES } from '../call-casts.js'
import { armCasts } from '../guest/casts.js'

describe('a module rewritten with one hook', () => {
  it('is armed without a hook for calls made late', () => {
    const hooks = new WebAssembly.Table({ element: 'anyfunc', initial: 1 })
    const lines = new TextEncoder().encode(JSON.stringify({ types: [], pairs: [] }))
    class Module extends WebAssembly.Module { static override customSections (_: unknown, name: string) { return name === CASTS_LINES ? [lines.buffer] : [] } }
    const wasm = { Module, Instance: WebAssembly.Instance } as unknown as typeof WebAssembly
    const instance = { exports: { [CASTS_HOOK]: hooks } } as unknown as WebAssembly.Instance
    const table = new WebAssembly.Table({ element: 'anyfunc', initial: 1 })
    expect(() => { armCasts(wasm, {} as WebAssembly.Module, instance, table) }).not.toThrow()
    expect([hooks.length, typeof hooks.get(0)]).toEqual([1, 'function'])
  })
})
