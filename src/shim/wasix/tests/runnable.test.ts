// A program published with the host's rewriting done (kernel/programs/runnable.ts): it is compiled as it is, and runs as
// the one it was made from, also where a start asks for a rewriting of its own.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { compileRunnable, runnable } from '../kernel/programs/prepare.js'
import { isRunnable } from '../kernel/programs/runnable.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const run = async (program: Uint8Array, name: string, mode: string, env: string[] = []): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: [`${name}.wasm`, mode], env })

/** The bytes the engine was given. */
async function compiled (bytes: Uint8Array, shares = false, casts = false, checks = false): Promise<Uint8Array> {
  const compile = vi.fn(async (_given: Uint8Array) => ({}))
  const validate = (made: BufferSource): boolean => WebAssembly.validate(made)
  await compileRunnable(bytes, { compile, validate } as unknown as typeof WebAssembly, shares, casts, checks)
  return compile.mock.calls[0]?.[0] as Uint8Array
}

describe('a program published already rewritten', () => {
  it('is marked once, and stays the same when asked for again', () => {
    const program = fixture('sleep-accept-growth')
    expect(isRunnable(program)).toBe(false)
    const ready = runnable(program)
    expect(isRunnable(ready)).toBe(true)
    expect(runnable(ready)).toBe(ready)
    expect(WebAssembly.validate(ready as Uint8Array<ArrayBuffer>)).toBe(true)
  })

  it('is given to the engine as it is, where another is rewritten first', async () => {
    const program = fixture('sleep-accept-growth')
    const ready = runnable(program)
    // As a start asks for it unless told otherwise: calls of another type allowed.
    expect(await compiled(ready, false, true)).toBe(ready)
    // Past the mark they are the bytes a start makes itself.
    expect(Buffer.from(ready.slice(-1000))).toEqual(Buffer.from((await compiled(program, false, true)).slice(-1000)))
    expect(await compiled(program)).not.toBe(program)
  })

  it('is rewritten all the same where its mark is of another rewriting', async () => {
    const ready = runnable(fixture('sleep-accept-growth')).slice()
    // The number after the name.
    ready[8 + 2 + 1 + 'orivon.runnable'.length] = 99
    expect(isRunnable(ready)).toBe(false)
    expect(await compiled(ready, false, true)).not.toBe(ready)
    const again = runnable(ready)
    expect(isRunnable(again)).toBe(true)
    expect(WebAssembly.Module.customSections(new WebAssembly.Module(again as Uint8Array<ArrayBuffer>), 'orivon.runnable')).toHaveLength(1)
  })

  it.each(['exceptions', 'asyncify'] as const)('makes calls of another type as before, with nothing added at its start: %s build', async (build) => {
    const program = fixture('linux-casts', build)
    const before = await run(program, 'linux-casts', '')
    expect(before.code).toBe(0)
    const ready = runnable(program)
    expect(await compiled(ready, false, true)).toBe(ready)
    expect(await run(ready, 'linux-casts', '')).toEqual(before)
  }, 60_000)

  it('uses memory another of its threads has just grown', async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      expect(await run(runnable(fixture('sleep-accept-growth')), 'sleep-accept-growth', 'grow')).toMatchObject({ stderr: '', stdout: 'used=3000\n' })
    }
  }, 60_000)

  it.each<[string, FixtureBuild, string]>([['linux-shared', 'asyncify', 'mapped'], ['linux-shared', 'exceptions', 'spawned']])(
    'shares memory as before: %s, %s build, %s', async (name, build, mode) => {
      const program = fixture(name, build)
      const before = await run(program, name, mode)
      expect(before.code).toBe(0)
      expect(await run(runnable(program), name, mode)).toEqual(before)
    }, 60_000)

  it('is given the memory of its family and checks of address 0, where a start asks for them', async () => {
    const ready = runnable(fixture('sleep-accept-growth'))
    for (const [shares, checks] of [[true, false], [false, true]] as const) {
      const bytes = await compiled(ready, shares, true, checks)
      expect(bytes).not.toBe(ready)
      expect(WebAssembly.validate(bytes as Uint8Array<ArrayBuffer>)).toBe(true)
    }
    expect(await run(ready, 'sleep-accept-growth', 'grow', ['ORIVON_NULL_CHECKS=1'])).toMatchObject({ stderr: '', stdout: 'used=3000\n' })
  }, 60_000)
})
