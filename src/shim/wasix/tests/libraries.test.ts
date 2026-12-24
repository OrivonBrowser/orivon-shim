// Programs that load libraries: dlopen, dlsym, needed libraries, what each thread sees, and what happens when a name has
// no definition. The expected output is what `wasmer run` 7.6.0 prints for the same build, save where a test says it traps.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

async function run (what: string): Promise<RunResult> {
  const files = Object.fromEntries(['one', 'two', 'needs'].map((name) => [`${name}.so`, fixture('libraries', `shared:${name}`)]))
  return await runProgram(fixture('libraries', 'dynamic'), { guestSource, files, args: ['libraries', what] })
}

describe('a program that loads libraries', () => {
  it('runs their constructors, gives their functions and data, and calls back into the program', async () => {
    const result = await run('basic')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'one: constructed', 'twice: 42', 'same pointer: 1', 'default finds it: 1', 'main itself: 101', 'calls back into main: 102',
      'weak missing: 1', 'opened again is the same: 1', 'bump: 11 12', 'close: 0', ''
    ].join('\n'))
    expect(result.code).toBe(0)
  })

  it('says why through dlerror when a library, a name or a handle is not there', async () => {
    const result = await run('errors')
    expect(result.stdout).toBe([
      'missing: failed to load module: Failed to find shared library ./nothing.so: entry not found', 'one: constructed',
      // Names the symbol, as Linux's dlerror does; Wasmer says "Missing export".
      'symbol: failed to resolve symbol: undefined symbol: nothing', 'close bad: -1', 'dlerror after: Invalid dl handle',
      'close main: 0', 'main: no error', ''
    ].join('\n'))
  })

  it('loads what a library needs, from LD_LIBRARY_PATH, once', async () => {
    const result = await run('needed')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('through: 16\ntwo has its own: 15\n')
  })

  it('gives every thread the same libraries, each with its own thread-local storage', async () => {
    const result = await run('threads')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'one: constructed', 'computing thread calls: 8', 'main bump: 11', 'thread bump: 11 12', 'thread sees: 5',
      'main bump: 12, value 9', ''
    ].join('\n'))
  })

  it('lays a closure in every thread\'s table, whoever made it and whenever', async () => {
    // The reference traps here: it lays a closure in the preparing thread's table only.
    const result = await run('closures')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'main: 15', 'thread calls the one made before it: 11', 'thread calls the one made while it ran: 102',
      'main calls the one the thread made: 1003', 'free: 0', ''
    ].join('\n'))
  })

  it('keeps a signal for a thread that is still linking its libraries', async () => {
    const result = await run('signal')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('caught while starting: 1\n')
    expect(result.code).toBe(0)
  })

  it('ends a program that calls a function nothing defines, as the reference does', async () => {
    const result = await run('unresolved')
    expect(result.stdout).toBe('one: constructed\nopened\n')
    expect(result.stderr).toBe('WASI error: Dynamically-linked symbol not found or has bad type: nowhere\n')
    expect(result.code).toBe(45)
  })
})
