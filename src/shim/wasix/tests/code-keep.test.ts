// Code a program makes that imports by name, and what it keeps for it (guest/local/code.ts), by a real program
// (fixtures/code-keep.c). Its modules are written beside it in WebAssembly's text form. What made code answers is held in
// the program against the same thing done by the C compiler's code, which prints "ok"; what is refused is the host's own.

import esbuild from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

const folder = mkdtempSync(join(tmpdir(), 'orivon-code-keep-'))
const said = join(folder, 'console')
let guestSource = ''
beforeAll(async () => {
  // What a guest prints on its console goes to a file, for the lines that say why code was refused.
  guestSource = `console.warn = (line) => { require('node:fs').appendFileSync(${JSON.stringify(said)}, line + '\\n') }\n${await buildGuest(esbuild) as string}`
}, 30_000)
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })

const BUILDS = ['exceptions', 'asyncify', 'dynamic'] as const
type Build = typeof BUILDS[number]

async function run (build: Build, part: string, env: readonly string[] = []): Promise<RunResult & { lines: string[] }> {
  writeFileSync(said, '')
  const result = await runProgram(fixture('code-keep', build), { guestSource, args: ['code-keep', part], env })
  return { ...result, lines: readFileSync(said, 'utf8').split('\n').filter((line) => line !== '') }
}
const ended = { code: 0, signal: null, stderr: '' }
const text = (...lines: string[]): string => `${lines.join('\n')}\n`

describe.each(BUILDS)('code a program makes and imports by name, %s build', (build) => {
  it.each([[], ['ORIVON_CALL_CASTS=0'], ['ORIVON_PREEMPT=1'], ['ORIVON_NULL_CHECKS=1']])('has typed tables, globals, memory and calls that leave no frame (%s)', async (...env) => {
    expect(await run(build, 'basics', env)).toEqual({ ...ended, lines: [], stdout: text('there: 1', 'tables of one type: ok',
      'the function table is as long: ok', 'a module that fills them as it starts: 0', 'its start function counted: ok',
      'call_ref of what a typed table holds: ok', 'return_call_indirect through one: ok', 'a slot with no code: ok',
      'an older module calls what a later one put there: ok', 'return_call_ref, a million deep: ok',
      'a second typed table, and a global kept: ok', 'which keeps its value: ok', 'the stack pointer: ok', "the program's own table: ok",
      "the program's function table: ok", 'memory.copy, memory.fill, v128 and an atomic: ok', 'a slot emptied again: ok') })
  })

  it('throws a tag in one module and catches it in another', async () => {
    expect(await run(build, 'tags')).toEqual({ ...ended, lines: [], stdout: text('tables of one type: ok', 'throws: 0', 'catches: 0',
      'a tag kept code made, thrown in one module and caught in another: ok', "the program's own tag: ok") })
  })

  it('finds a name in the latest kept, then in the program, and says which nobody exports', async () => {
    const { lines, ...result } = await run(build, 'names')
    expect(result).toEqual({ ...ended, stdout: text('before its names are kept: -EINVAL', 'the slot is as it was: ok', 'kept: 0', 'then: 0',
      "the kept one goes before the program's: ok", 'kept again: 0', 'what is installed keeps what it was given: ok', 'then: 0',
      'the latest kept goes first: ok', 'a function nobody exports: -EINVAL', 'a reference nobody exports: -EINVAL',
      'a name every object of JavaScript has: -EINVAL', 'kept, a name nobody exports: -EINVAL', 'kept, a start function that traps: -EINVAL',
      'which kept nothing: -EINVAL', 'tables of one type: ok', 'a table of another type: -EINVAL', 'no module: -EINVAL', 'no bytes: -EINVAL',
      'a length below zero: -EINVAL', 'bytes outside the memory: -EFAULT', 'the slot is as it was: ok') })
    for (const name of ['added', 'nobody', 'nobody_either', 'toString', 'half_kept']) {
      // One line, though "nobody" was asked for twice.
      expect(lines.filter((line) => line.includes(`"${name}" from "x", which neither the program nor code it kept exports`)), name).toHaveLength(1)
    }
    for (const words of ['"typed"', 'trapped as it started', 'magic word', '-1 bytes']) expect(lines.filter((line) => line.includes(words)), words).toHaveLength(1)
    expect(lines).toHaveLength(10)
  })

  it('is each thread\'s own: 5,000 installs in each of two threads, then in the first', async () => {
    const { lines, ...result } = await run(build, 'threads')
    expect(result).toEqual({ ...ended, stdout: text("a thread's 5,000: ok", "a thread's 5,000: ok", "the first thread's, after: ok") })
    // Each looked for the tables of another before it had its own.
    expect(lines).toHaveLength(3)
  })

  it('is 64 functions of one module, put in a typed table by a segment', async () => {
    expect(await run(build, 'batch')).toEqual({ ...ended, lines: [], stdout: text('tables of one type: ok', '64 functions: 0', 'each in its place: ok') })
  })

  it('may hold branch hints beside instructions that are rewritten', async () => {
    expect(await run(build, 'hints')).toEqual({ ...ended, lines: [], stdout: text('with hints and atomics: 0', 'its sum: ok', 'its branches: ok', 'its memory: ok') })
  })

  it('may lie above 2 GB', async () => {
    const { stdout, ...result } = await run(build, 'high')
    expect(result).toEqual({ ...ended, lines: [] })
    expect(['no memory above 2 GB\n', text('above 2 GB: ok', 'kept: 0', 'installed: 0', 'called: ok')]).toContain(stdout)
  })
})
