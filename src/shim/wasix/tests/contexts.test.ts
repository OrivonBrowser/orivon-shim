// Contexts and calls through the function table, with real programs (fixtures/contexts.c), each beside what Wasmer 7.6.0
// prints for it. The one difference is `stacks`: Wasmer lets one context write over another's frames.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('contexts')
const run = async (name: string): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['contexts.wasm', name] })

describe('contexts', () => {
  it.each([
    ['order', 'a1 b1 a2 main\n'],
    ['stacks', 'intact \n'],
    ['many', 'switched 4000 times\n'],
    ['longjmp', 'set jumped \n'],
    ['recurses', 'depth 2000\n\n'],
    ['calls', 'call_dynamic in a context: 0 10\nswitched out from a call, back\n']
  ])('%s', async (name, stdout) => {
    expect(await run(name)).toEqual({ code: 0, signal: null, stdout, stderr: '' })
  })

  // The build without exceptions keeps a setjmp's frames in the free part of the running context's stack.
  it('jumps inside a context and refuses a fork there, in the build with fork', async () => {
    const forking = fixture('contexts', 'asyncify')
    const output = async (name: string): Promise<string> => (await runProgram(forking, { guestSource, args: ['contexts.wasm', name] })).stdout
    expect(await output('longjmp')).toBe('set jumped \n')
    expect(await output('forks')).toBe('fork in a context: -1 1\n\n')
  })

  it('answers each mistake with the errno Wasmer answers', async () => {
    expect((await run('errors')).stdout).toBe([
      'switch to itself 0', 'switch to none -1 28', 'destroy main -1 28', 'destroy none 0', 'destroy 0, again 0',
      'switch to destroyed -1 28', 'create of an empty slot 28', 'create of a wrong type 28', 'create at a bad pointer 78', '', ''
    ].join('\n'))
  })

  it('ends with 129 when a context returns', async () => {
    expect(await run('returns')).toMatchObject({ code: 129, stdout: 'in the context\n' })
  })

  it('ends with the status a context exits with', async () => {
    expect(await run('exits')).toMatchObject({ code: 7, stdout: 'bye from the context\n' })
  })

  it('ends as a trap in the first context does when a context traps', async () => {
    expect(await run('traps')).toMatchObject({ code: null, signal: 6 })
  })
})
