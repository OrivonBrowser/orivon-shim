// What a program that execs, ends or is signalled leaves behind (fixtures/exec-and-end.c): a call under way reaches nothing of
// the program that comes after, output nobody reads holds nothing up, and a signal that ends always ends.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('exec-and-end')
const run = async (args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['/exec-and-end.wasm', ...args], files: { 'exec-and-end.wasm': program }, ...options })

/** A sink that never takes what it is handed, as a site that reads nothing. */
const never = async (): Promise<void> => await new Promise<void>(() => {})

describe('a program that execs while a thread is at work', () => {
  it('becomes one program when two of its threads exec at once, and it ends when killed', async () => {
    const result = await run(['exec-twice'])
    expect(result.stdout).toMatch(/^(a+|b+)killed 9\n\1?/)
    const [before, after] = result.stdout.split('killed 9\n') as [string, string]
    expect(new Set(before).size).toBe(1)
    expect(after).toBe('')
  })

  it('leaves the new program untouched by a read under way', async () => {
    expect((await run(['exec-reading'])).stdout).toBe('written 0\n')
  })

  it('gives the new program no descriptor from an open under way', async () => {
    // Which call is under way at the exec is chance, so the exec is tried several times.
    const results = await Promise.all(Array.from({ length: 8 }, async () => await run(['exec-opening'])))
    expect(results.map((result) => result.stdout)).toEqual(Array(8).fill('extra 0\n'))
  }, 90_000)
})

describe('output nobody reads', () => {
  it('ends with the process that was writing it, and the program is still told to have ended', async () => {
    expect(await run(['kill-flood'], { stdout: never })).toMatchObject({ code: 9, signal: null })
  })

  it('is all there for a site that reads it slowly, written just before exit', async () => {
    let got = 0
    let wrong = 0
    const result = await run(['much-then-exit'], {
      stdout: async (data) => {
        for (let index = 0; index < data.length; index += 4099) if (data[index] !== (got + index) % 251) wrong++
        got += data.length
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
    })
    expect([result.code, got, wrong]).toEqual([0, 10 << 20, 0])
  })
})

describe('a signal', () => {
  it('ends a program that only computes', async () => {
    expect((await run(['terminate-busy'])).stdout).toBe('signal 15\n')
  })

  it('is not lost when it comes around an exec', async () => {
    expect((await run(['terminate-exec'])).stdout).toBe('lost 0\n')
  })
})

describe('children', () => {
  it('are each taken by one wait', async () => {
    expect((await run(['two-waits'])).stdout).toBe('took it 1\n')
  })

  it('are not started by a program that has ended, which would take their places for good', async () => {
    // The ones it did start never end by themselves, and go on without it.
    const result = await run(['orphans'], { onStart: (kernel) => { void kernel.left.then(() => { kernel.close() }) } })
    expect(result.stdout).toBe('room 63\n')
  })
})
