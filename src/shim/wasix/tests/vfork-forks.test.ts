// A vfork child that forks, or calls vfork itself (fixtures/vfork-forks.c): the thread it borrows goes from one to the next and back.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const run = async (mode: string, build: 'asyncify' | 'exceptions'): Promise<string> =>
  (await runProgram(fixture('vfork-forks', build), { guestSource, args: ['program', mode] })).stdout

it('copies the memory for a child that forks, whose own child outlives it', async () => {
  expect(await run('fork', 'asyncify')).toBe('child 5 1, copy kept its write 0, still here\n')
})

describe.each(['asyncify', 'exceptions'] as const)('the %s build', (build) => {
  it('gives the thread back to each parent in turn', async () => {
    expect(await run('nested', build)).toBe('1 1 1\n')
  })

  it('keeps a signal for a child that has lent its thread until it has it back', async () => {
    expect(await run('held', build)).toBe('the handler ran in phase 2\n')
  })
})
