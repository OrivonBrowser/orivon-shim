// What the rewriting leaves alone, what it converts, and what happens on an engine that cannot take it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowCallCasts, CASTS_LINES } from '../call-casts.js'
import { compileRunnable } from '../kernel/programs/prepare.js'

afterEach(() => { vi.restoreAllMocks() })

const section = (id: number, body: number[]): number[] => [id, body.length, ...body]

/**
 * One function of the table, `has` (one parameter, which it returns), called through a pointer as `wants` with -1, or with 0.1 for an f64;
 * `call` is the instruction.
 */
function one (has: number, wants: number[], result: number, call = 0x11): Uint8Array<ArrayBuffer> {
  const given = wants.flatMap((kind) => kind === F64 ? [0x44, 0x9a, 0x99, 0x99, 0x99, 0x99, 0x99, 0xb9, 0x3f] : [0x41, 0x7f])
  const code = (body: number[]): number[] => [body.length, ...body]
  return new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [2, 0x60, 1, has, 1, has, 0x60, wants.length, ...wants, 1, result]),
    ...section(3, [2, 0, 1]),
    ...section(4, [1, 0x70, 0, 1]),
    ...section(7, [1, 3, 114, 117, 110, 0, 1]),
    ...section(9, [1, 0, 0x41, 0, 0x0b, 1, 0]),
    // `run` takes what the pointer's type takes, and ignores it.
    ...section(10, [2, ...code([0, 0x20, 0, 0x0b]), ...code([0, ...given, 0x41, 0, call, 1, 0, 0x0b])])
  ])
}

const I32 = 0x7f
const F64 = 0x7c
const I64 = 0x7e

const linesOf = async (bytes: Uint8Array): Promise<number> => {
  const module = await WebAssembly.compile(allowCallCasts(bytes) as Uint8Array<ArrayBuffer>)
  const [found] = WebAssembly.Module.customSections(module, CASTS_LINES)
  return found === undefined ? 0 : (JSON.parse(new TextDecoder().decode(found)) as { pairs: number[] }).pairs.length / 2
}

describe('casts', () => {
  it('passes a 32-bit number to a 64-bit parameter without its sign, as Linux\'s machines do', async () => {
    const { instance } = await WebAssembly.instantiate(allowCallCasts(one(I64, [I32], I64)) as Uint8Array<ArrayBuffer>)
    expect((instance.exports['run'] as (a: number) => bigint)(0)).toBe(0xffffffffn)
  })

  it('converts the call a function ends in, which leaves no frame behind', async () => {
    const RETURN_CALL_INDIRECT = 0x13
    const { instance } = await WebAssembly.instantiate(allowCallCasts(one(I64, [I32, I32], I64, RETURN_CALL_INDIRECT)) as Uint8Array<ArrayBuffer>)
    const run = instance.exports['run'] as (a: number, b: number) => bigint
    expect([run(0, 0), run(0, 0)]).toEqual([0xffffffffn, 0xffffffffn])
  })

  it('keeps a tail call of the right type one, for any number of functions that hand on to each other', async () => {
    // f(left): left === 0 ? 7 : table[0](left - 1); g, of another type, makes the module one that needs converting.
    const f = [0, 0x20, 0, 0x45, 0x04, 0x40, 0x41, 7, 0x0f, 0x0b, 0x20, 0, 0x41, 1, 0x6b, 0x41, 0, 0x13, 0, 0, 0x0b]
    const g = [0, 0x42, 0, 0x0b]
    const bytes = new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0,
      ...section(1, [2, 0x60, 1, I32, 1, I32, 0x60, 1, I64, 1, I64]),
      ...section(3, [2, 0, 1]),
      ...section(4, [1, 0x70, 0, 2]),
      ...section(7, [1, 3, 114, 117, 110, 0, 0]),
      ...section(9, [1, 0, 0x41, 0, 0x0b, 2, 0, 1]),
      ...section(10, [2, f.length, ...f, g.length, ...g])
    ])
    const allowed = allowCallCasts(bytes)
    expect(allowed).not.toBe(bytes)
    const { instance } = await WebAssembly.instantiate(allowed as Uint8Array<ArrayBuffer>)
    expect((instance.exports['run'] as (a: number) => number)(1_000_000)).toBe(7)
  })

  it('says a call that takes an integer for a floating-point number', async () => {
    expect(await linesOf(one(F64, [I32], F64))).toBe(1)
  })

  it('gives a double to a parameter of type float as its low half, as Linux does, and says nothing', async () => {
    const F32 = 0x7d
    const bytes = one(F32, [F64], F32)
    expect(await linesOf(bytes)).toBe(0)
    const { instance } = await WebAssembly.instantiate(allowCallCasts(bytes) as Uint8Array<ArrayBuffer>)
    expect(new Uint32Array(Float32Array.of((instance.exports['run'] as (a: number) => number)(0)).buffer)[0]).toBe(0x9999999a)
  })

  it('says nothing of a call whose number of arguments alone differs: Linux leaves them where they are not read', async () => {
    const bytes = one(I32, [I32, I32], I32)
    expect(allowCallCasts(bytes)).not.toBe(bytes)
    expect(await linesOf(bytes)).toBe(0)
  })

  it('adds nothing to a module without a call that needs it', () => {
    const bytes = one(I32, [I32], I32)
    expect(allowCallCasts(bytes)).toBe(bytes)
  })
})

describe('an engine that cannot take the rewriting', () => {
  const bytes = one(I64, [I32], I64)

  it('without WebAssembly GC gets the module as it was', async () => {
    const compile = vi.fn(WebAssembly.compile)
    await compileRunnable(bytes, { ...WebAssembly, validate: () => false, compile }, false, true)
    expect(compile.mock.calls[0]?.[0]).toEqual(bytes)
  })

  it('that refuses the rewritten module compiles it once more as it was, saying so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const compile = vi.fn(WebAssembly.compile).mockRejectedValueOnce(new WebAssembly.CompileError('no'))
    const { module } = await compileRunnable(bytes, { ...WebAssembly, CompileError: WebAssembly.CompileError, compile }, false, true)
    expect(module).toBeInstanceOf(WebAssembly.Module)
    expect(compile).toHaveBeenCalledTimes(2)
    expect(compile.mock.calls[1]?.[0]).toEqual(bytes)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
