// Libraries that fail: one that does not load in a program with threads, a needed one no engine reads, threads that add
// to the record at once, a context switched from a library the program was linked with.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const lib = (name: string): Uint8Array => fixture('library-failures', `shared:${name}`)

async function run (build: FixtureBuild, what: string, files: Record<string, Uint8Array>): Promise<RunResult> {
  return await runProgram(fixture('library-failures', build), { guestSource, files, args: ['library-failures', what] })
}

describe('a program whose libraries fail', () => {
  it('keeps every thread\'s table level after one did not load', async () => {
    const result = await run('dynamic', 'bad', { 'bad.so': lib('bad'), 'good.so': lib('good') })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('bad: failed\nmain: 10\nthread: 10\n')
  })

  it('stops, saying why, when a library it needs cannot be read', async () => {
    const result = await run('needs:needed', '', { 'lib/needed.so': lib('needed').slice(0, 40) })
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/Linker error: .*needed\.so/)
  })

  it('applies what is added to the record while it applies the record', async () => {
    const result = await run('dynamic', 'names', { 'many.so': lib('many') })
    expect(result.stdout).toBe('wrong 0\n')
    // Four threads look up every name of a large library: 5 s alone on a slow Mac, some times that beside other tests.
  }, 120_000)

  it('gets a library open while another thread only reads the clock', async () => {
    const result = await run('dynamic', 'polling', { 'good.so': lib('good') })
    expect(result.stdout).toBe('opened 1, soon 1\n')
  })

  it('switches contexts from inside a library it was linked with', async () => {
    const result = await run('needs:through', '', { 'lib/through.so': lib('through') })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('in\nmain 0\nback in\nmain 0\n')
  })
})
