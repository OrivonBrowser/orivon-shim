// The proc_* calls with a real program (fixtures/processes.c): exec, posix_spawn, waitpid, getppid, and how a program is
// found. The answers are those of `wasmer run` for the same cases, except where it differs from POSIX.

import { makeExecutable } from './support/executable.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { InputQueue } from '../kernel/input.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
const folders: string[] = []
beforeAll(async () => { guestSource = await buildGuest(esbuild) })
afterAll(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }) })

const program = fixture('processes')

function folderOf (files: Readonly<Record<string, string | Uint8Array>>): string {
  const folder = mkdtempSync(join(tmpdir(), 'orivon-wasix-processes-'))
  folders.push(folder)
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true })
    writeFileSync(join(folder, name), content)
    // What a test puts there is there to be run, `chmod +x` done: its format is what is refused.
    makeExecutable(folder, name)
  }
  return folder
}

/** `/program.wasm` is the program itself, so that it can start itself. */
async function run (args: string[], files: Readonly<Record<string, string | Uint8Array>> = {}, options: Partial<RunOptions> = {}): Promise<RunResult> {
  return await runProgram(program, {
    guestSource,
    args: ['program.wasm', ...args],
    env: ['FROM_PARENT=yes', 'PATH=/bin'],
    dir: folderOf({ 'program.wasm': program, ...files }),
    stdin: new InputQueue(),
    ...options
  })
}

const lines = (result: RunResult): string[] => result.stdout.split('\n').filter((line) => line !== '')

describe('exec and posix_spawn', () => {
  it('pass arguments that hold newlines, spaces and nothing, to a spawned child and to the program it becomes', async () => {
    const block = ['argv[0]=x;', 'argv[1]=child;', 'argv[2]=args;', 'argv[3]=with', 'newline;', 'argv[4]=;', 'argv[5]=sp ace;']
    expect(lines(await run(['args']))).toEqual([...block, 'spawn=0', 'child=exit 0', ...block])
  })

  it('reads the older newline separated form, keeping a trailing newline out of the arguments', async () => {
    expect(lines(await run(['exec3']))).toEqual(['argv[0]=x;', 'argv[1]=child;', 'argv[2]=args;', 'argv[3]=y;'])
  })

  it('gives a program with no arguments its own name', async () => {
    expect((await run(['empty-argv'])).stdout).toBe('unknown case \n')
  })

  it('gives the new program the environment it was handed, and the caller\'s own when handed none', async () => {
    const printed = lines(await run(['env', 'exec']))
    // Which of a parent and its new child prints first is nobody's promise: each three lines are one start.
    const starts = [0, 3, 6, 9].map((from) => printed.slice(from, from + 3).sort())
    expect(starts).toEqual([
      ['A=1 FROM_PARENT=-', 'child=exit 0', 'spawn=0'],
      ['A=- FROM_PARENT=-', 'child=exit 0', 'spawn-empty=0'],
      ['A=- FROM_PARENT=yes', 'child=exit 0', 'spawn-null=0'],
      ['A=1 FROM_PARENT=-']
    ])
  })

  it('answers what execve answers for a program that is not there, not a program, a folder, or too long', async () => {
    const result = await run(['exec-errors'], { 'noexec.tmp': 'just text\n', 'empty.tmp': '', 'plain.tmp': 'x', 'adir.tmp/kept': '' })
    const codes = [44, 54, 45, 45, 2, 37, 44]
    expect(lines(result)).toEqual([
      ...codes.map((code) => `execv=${code}`),
      ...codes.map((code) => `spawn=${code}`),
      'execvp-missing=44', 'spawnp-missing=44'
    ])
  })

  it('runs a script through its interpreter and refuses a script that runs itself', async () => {
    const result = await run(['script'], { 'script.tmp': '#!/program.wasm child args\n', 'loop.tmp': '#!./loop.tmp\n' })
    expect(lines(result)).toEqual(['unknown case child args', 'spawn=0', 'child=exit 2', 'loop=32'])
  })

  it('searches PATH for a bare name when asked to, and only then', async () => {
    const result = await run(['search'], { 'bin.tmp/tool.tmp': '#!/program.wasm child args\n' })
    expect(lines(result)).toEqual(['unknown case child args', 'spawnp=0', 'child=exit 2', 'spawn-no-search=44', 'unknown case child args'])
  })

  it('finds a program the site serves in a folder of PATH, with or without .wasm', async () => {
    const served = folderOf({ 'bin/program.wasm': program, 'bin.tmp/tool.tmp.wasm': program })
    const result = await run(['search', 'served'], {}, { serve: served })
    // The site serves a program where PATH looks, under the name without `.wasm`.
    expect(lines(result).slice(0, 2)).toEqual(['unknown case ', 'spawnp=0'])
  })

  it('has no shell unless the site serves one', async () => {
    expect((await run(['shell'])).stdout).toContain('popen=')
  })
})

describe('the older proc_spawn and dropped rights', () => {
  it('hands back the caller\'s ends at its lowest numbers, and refuses a seek whose right was dropped', async () => {
    const out = lines(await run(['handles']))
    const [, first, second, third, lowest] = /^ends=(\d+) (\d+) (\d+) lowest=(\d+)$/.exec(out[1] ?? '') ?? []
    expect([Number(first), Number(second), Number(third)]).toEqual([6, 7, 8])
    expect(Number(lowest)).toBe(9)
    expect(out.filter((_, at) => at !== 1)).toEqual(['spawn=0', 'stat=0', 'drop=0', 'seek=70', 'regrow=76'])
  })
})

describe('waiting for children', () => {
  it('collects a named child, any child and group 0, and says ECHILD where there is none', async () => {
    expect(lines(await run(['wait']))).toEqual([
      'nochild=12', 'nochild-nohang=12', 'nohang-pid=0', 'child=exit 5', 'again=12', 'nohang-any=0', 'any-is-child=1',
      'zero-is-child=1', 'not-mine=12', 'grandchild=exit 5', 'parent-of-grandchild=exit 3', 'late=exit 7'
    ])
  })

  it('counts an uncollected child against the family\'s most, and gives the room back when it is collected', async () => {
    expect(lines(await run(['many']))).toEqual(['limited=1 error=6', 'after=0', 'child=exit 0', 'reaped=200'])
    // Some two hundred and seventy programs, one after another.
  }, 60_000)

  it('tells a parent its child ended', async () => {
    expect(lines(await run(['sigchld']))).toEqual(['child=exit 5', 'sigchld=1'])
  })

  it('knows the parent of a process, and no parent for the program the site started', async () => {
    expect(lines(await run(['ppid']))).toEqual(['main-ppid-positive=0', 'ppid-is-parent=1', 'child=exit 0', 'parent-of-unknown=8', 'parent-of-child=8'])
  })
})
