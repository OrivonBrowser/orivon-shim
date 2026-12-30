// Libraries of a program linked statically (../guest/local/static-libraries.ts): what they find of the program by its list of names,
// their place in every thread's table beside the slots the program reserves, and what a library that cannot load is told by.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

async function run (what: string): Promise<RunResult> {
  const files = { ...Object.fromEntries(['one', 'lacks', 'data', 'same'].map((name) => [`${name}.so`, fixture('static-libraries', `shared:${name}`)])), 'text.so': new TextEncoder().encode('no module') }
  return await runProgram(fixture('static-libraries', 'exceptions'), { guestSource, files, args: ['static-libraries', what] })
}

describe('a statically linked program that opens libraries', () => {
  it('gives them its functions and data, and every thread has them, with storage of its own', async () => {
    const result = await run('all')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'slots: 0 0', 'filled: 8 10', 'constructed: 42', "its pointer: 15, the program's own: 1", 'errno: 7 7, value 42, datum 33', 'errno by its name: 5',
      'its own storage: 15', 'a thread from before: 11 12', 'a thread from after: 11', 'its errno: 6', 'a thread of its own: 11', "another's names: -6 34", 'a module of its own: 101', 'jumps: 4 5', 'opened again: 1',
      'closed: 0 0 -8, another: 1, with its first values: 11', ''
    ].join('\n'))
    expect(result.code).toBe(0)
  })

  it('says which name or file is wrong, and goes on', async () => {
    const result = await run('wrong')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'failed to load module: Failed to find shared library /nothing.so: entry not found',
      'failed to load module: /text.so: not a WebAssembly module',
      'failed to load module: undefined symbol: no_such_datum',
      'failed to resolve symbol: undefined symbol: nothing',
      "the program's: 1 1", ''
    ].join('\n'))
    expect(result.code).toBe(0)
  })

  it('ends a program whose library calls a function nobody has, naming it', async () => {
    const result = await run('lacks')
    expect(result.stdout).toBe('opened\n')
    expect(result.stderr).toBe('WASI error: Dynamically-linked symbol not found or has bad type: nowhere\n')
    expect(result.code).toBe(45)
  })

  it('says why none loads where its table may not grow', async () => {
    const result = await runProgram(fixture('static-full'), { guestSource, files: { 'one.so': fixture('static-libraries', 'shared:one') } })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('failed: failed to load module: the function table of the program cannot grow: link it with --growable-table\n')
    expect(result.code).toBe(0)
  })
})
