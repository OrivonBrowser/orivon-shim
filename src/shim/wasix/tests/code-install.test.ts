// WebAssembly a program makes while it runs (guest/local/code.ts), by real programs (fixtures/code-install.c,
// code-shared.c). What a made function answers is held in the program against the same function as the C compiler made
// it, which prints "ok"; what is refused, and where a slot is empty, are the host's own.

import esbuild from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

const folder = mkdtempSync(join(tmpdir(), 'orivon-code-'))
const said = join(folder, 'console')
let guestSource = ''
beforeAll(async () => {
  // What a guest prints on its console goes to a file, for the lines that say why code was refused.
  guestSource = `console.warn = (line) => { require('node:fs').appendFileSync(${JSON.stringify(said)}, line + '\\n') }\n${await buildGuest(esbuild) as string}`
}, 30_000)
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })

const BUILDS = ['exceptions', 'asyncify', 'dynamic'] as const
type Build = typeof BUILDS[number]
const LIBRARY = { '/more.so': fixture('code-install', 'shared:more') }

/** Runs one part, and answers what it printed and what the host said. */
async function run (build: Build, args: readonly string[], env: readonly string[] = []): Promise<RunResult & { lines: string[] }> {
  writeFileSync(said, '')
  const result = await runProgram(fixture('code-install', build), { guestSource, args: ['code-install', ...args], env, files: LIBRARY })
  return { ...result, lines: readFileSync(said, 'utf8').split('\n').filter((line) => line !== '') }
}
const ended = { code: 0, signal: null, stderr: '' }
const text = (...lines: string[]): string => `${lines.join('\n')}\n`

describe.each(BUILDS)('code a program makes, %s build', (build) => {
  it.each([[], ['ORIVON_CALL_CASTS=0'], ['ORIVON_PREEMPT=1']])('is called, calls back, and gives its slot back (%s)', async (...env) => {
    expect(await run(build, ['basics'], env)).toEqual({ ...ended, lines: [], stdout: text('there: 1',
      'slots follow one another: ok', 'installed: 0', 'multiplies: ok', 'calls the program: ok', 'calls through the table: ok',
      'calls made code through the table: ok', 'filled: 0', 'a filled slot: ok', 'in its place: 0', 'made code there: ok',
      'the slot beside it: ok', 'given back: ok') })
  })

  it('is each thread\'s own: 1,000 functions in 9 threads, before and after the slots were reserved', async () => {
    expect(await run(build, ['threads'])).toEqual({ ...ended, lines: [], stdout: text('threads running before: ok', 'threads started after: ok', 'the first thread, last: ok') })
  })

  it('is refused where it breaks a rule, in a line that says why, and leaves the slot as it was', async () => {
    const { lines, ...result } = await run(build, ['rules'])
    expect(result).toEqual({ ...ended, stdout: text('not a module: -EINVAL', 'no bytes: -EINVAL', "another module's import: -EINVAL",
      'another name: -EINVAL', 'code that is not valid: -EINVAL', 'an import of another type: -EINVAL', 'an import of an empty slot: -EINVAL',
      'an import past the table: -EINVAL', 'an import that is not given: -EINVAL', 'a slot past the table: -EINVAL', 'more slots than exports: -EINVAL',
      'a start function that traps: -EINVAL', 'a count below zero: -EINVAL', 'bytes outside the memory: -EFAULT', 'imports outside the memory: -EFAULT',
      'slots outside the memory: -EFAULT', 'a length below zero: -EINVAL', 'a fill past the table: -EINVAL', 'a fill with nothing: -EINVAL',
      'no slots: -EINVAL', 'slots below zero: -EINVAL', 'more slots than an engine has: -ENOTSUP', 'the slot is as it was: ok',
      'and takes a good one: ok', 'reserving still works: ok') })
    // One for each `code_install` that answered EINVAL, and one for the slots that could not be had.
    expect(lines).toHaveLength(15)
    for (const words of ['magic word', '"env"', '"e" "memory"', 'i32.mul', 'expected type', 'holds nothing in this thread', 'past the end of the table', 'exports no function "1"', 'trapped as it started', '-1 bytes', '--growable-table']) {
      expect(lines.filter((line) => line.includes(words)), words).not.toHaveLength(0)
    }
  })

  it('may lie above 2 GB, with its lists', async () => {
    const { stdout, ...result } = await run(build, ['high'])
    expect(result).toEqual({ ...ended, lines: [] })
    expect(['no memory above 2 GB\n', text('above 2 GB: ok', 'installed: 0', 'reads there: ok')]).toContain(stdout)
  })

  it('follows memory another thread grew', async () => {
    expect(await run(build, ['growth'])).toEqual({ ...ended, lines: [], stdout: text('installed: 0', 'made code in memory another thread grew: ok') })
  })

  it('keeps its slots beside closures', async () => {
    expect(await run(build, ['beside'])).toEqual({ ...ended, lines: [], stdout: text('a thread running before: ok', 'a thread started after: ok', 'the thread that made them: ok') })
  })

  it('is a context, a signal handler, and below a suspended stack', async () => {
    expect(await run(build, ['frames'])).toEqual({ ...ended, lines: [], stdout: text('a context that is made code: 0', 'suspended below made code: away there back',
      'and again: away again back', 'a handler that is made code and makes some: ok', 'a signal below made code: ok', 'its handler ran: ok',
      'a start function that switches: 0 away refused', ...(build === 'asyncify' ? [] : ['a jump through made code: ok'])) })
  })

  it('is called through pointers of other types, also where a slot changes type', async () => {
    // Nothing is said of a call that gives more arguments or fewer: no number is converted.
    expect(await run(build, ['casts'])).toEqual({ ...ended, lines: [], stdout: text("exact types, the slot's type changing: ok", 'called with another type: ok', 'called with too many: ok', 'filled, and called with another type: ok') })
  })

  it('may end the program from its start function', async () => {
    expect(await run(build, ['ended'])).toEqual({ code: 3, signal: null, stderr: '', lines: [], stdout: 'exits from a start function\n' })
  })
})

it('keeps its slots beside libraries loaded in between', async () => {
  expect(await run('dynamic', ['beside', '/more.so'])).toEqual({ ...ended, lines: [], stdout: text('a thread running before: ok', 'a thread started after: ok', 'the thread that made them: ok') })
})

it('has its slots, empty, in a forked child', async () => {
  expect(await run('asyncify', ['forks'])).toEqual({ ...ended, lines: [], stdout: text('child, filled: ok', 'child, installed: ok', 'child, the next slot: ok', 'parent: ok') })
})

it('reaches memory shared with other programs', async () => {
  const result = await runProgram(fixture('code-shared'), { guestSource })
  expect(result).toEqual({ ...ended, stdout: text('installed 0', 'in the segment 1 1', 'in its own memory 1 1', 'from the segment 0', 'called 1', 'without memory 0', 'called 42',
    'kept 0', 'installed 0', 'by name, in the segment 1 1 1', 'by name, in its own memory 1 1 1') })
})

it('is given no name that the host\'s own objects have by themselves', async () => {
  const { stdout } = await runProgram(fixture('code-names'), { guestSource })
  expect(stdout).toBe(text("a module's name: -EINVAL, kept: -EINVAL", 'a name beside the numbers: -EINVAL, kept: -EINVAL', "a name beside the program's: -EINVAL, kept: -EINVAL", 'a name beside the shared memory: -EINVAL, kept: -EINVAL'))
})
