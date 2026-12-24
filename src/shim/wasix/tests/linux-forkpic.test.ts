// Programs with both shared libraries and fork (forkpic). The expected output of the first test is what Linux prints for
// the same source built with -DLIB_<name> for each library.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

async function run (what: string, more: Record<string, Uint8Array> = {}): Promise<RunResult> {
  const files = Object.fromEntries(['forks', 'later'].map((name) => [`${name}.so`, fixture('linux-forkpic', `forkpic-shared:${name}`)]))
  return await runProgram(fixture('linux-forkpic', 'forkpic'), { guestSource, files: { ...files, ...more }, args: ['forkpic', what] })
}

describe('a program with shared libraries and fork', () => {
  it('forks from inside its libraries and from their callbacks, and goes on as on Linux', async () => {
    const result = await run('all')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'child in library: local 12 tls 9 counter 101 before 24',
      'parent in library: local 12 tls 8 counter 100 status 5',
      'fork in library: 13',
      'child of a callback: 6006',
      'parent of a callback: 305006',
      'longjmp over library frames: 33',
      'vfork in library: 9',
      'system in library: 4',
      'contexts in library: 9',
      'child in library: local 6 tls 9 counter 101 before 12',
      'parent in library: local 6 tls 8 counter 100 status 5',
      'thread: tls 7, library fork 7',
      'after the thread: tls 9',
      'fork in a handler: 6',
      'child opened another: 41',
      'grandchild: tls 9, symbol 1',
      'parent opened another: 41',
      'child in library: local 3 tls 11 counter 101 before 6',
      'parent in library: local 3 tls 10 counter 100 status 5',
      'child in library: local 9 tls 11 counter 101 before 18',
      'parent in library: local 9 tls 10 counter 100 status 5',
      'shared mapping: 43, library fork after it: 10', ''
    ].join('\n'))
    expect(result.code).toBe(0)
  })

  it('refuses fork while a library runs its constructors', async () => {
    const result = await run('constructor')
    expect(result.stdout).toBe('fork in a constructor: -1 ENOTSUP\n')
    expect(result.code).toBe(0)
  })

  it('refuses a library built without fork support, which fork would run through', async () => {
    const result = await run('refused', { 'other.so': fixture('libraries', 'shared:one') })
    expect(result.stdout).toContain('the library was built without fork support')
  })

  it('refuses a library of this build in a program without fork', async () => {
    const result = await runProgram(fixture('libraries', 'dynamic'), { guestSource, files: { 'one.so': fixture('linux-forkpic', 'forkpic-shared:later') }, args: ['libraries', 'basic'] })
    expect(result.stdout + result.stderr).toContain('built for a program with fork')
  })
})
