import { describe, expect, it } from 'vitest'
import { invokesOf } from '../guest/exceptions.js'
import type { Guest } from '../guest/types.js'
import type { FunctionType } from '../module-info.js'

const { Tag } = WebAssembly as unknown as { Tag: new (type: { parameters: string[] }) => object }

/** What the functions that catch are made against, once a program's table, stack pointer and tag exist. */
const guest = (): Guest => ({
  wasm: WebAssembly,
  table: new WebAssembly.Table({ element: 'anyfunc', initial: 1 }),
  stackPointer: new WebAssembly.Global({ value: 'i32', mutable: true }, 0),
  cppTag: new Tag({ parameters: ['i32'] }),
  lookup: (name: string) => name === '__orivon_threw' ? () => {} : undefined
}) as unknown as Guest

describe('the functions that catch a throw', () => {
  it('are made for a call with each kind of result, a SIMD vector among them', () => {
    const invokes = invokesOf(guest())
    for (const results of [[], ['i32'], ['i64'], ['f32'], ['f64'], ['v128']]) {
      const type = { parameters: ['i32'], results } as unknown as FunctionType
      expect(() => invokes.importOf(`invoke_${results[0] ?? 'v'}`, type)).not.toThrow()
    }
  })
})
