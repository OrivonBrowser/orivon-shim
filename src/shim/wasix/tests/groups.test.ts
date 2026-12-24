// kill() of a process group (fixtures/groups.c), in a family whose first number is not 1, which -1 would name.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a signal to a process group', () => {
  it('reaches the members the kernel knows, and a group that is not there is ESRCH', async () => {
    const result = await runProgram(fixture('groups', 'asyncify'), { guestSource, pid: 100 })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'a group that is not there: ESRCH, ESRCH',
      'every other program, where there is none: ESRCH',
      'own group: ok [P]',
      "the first program's group, by number: ok [P]",
      'every other program: ok [ABa]',
      'the group of one that has a child: ok [Aa]',
      'the group of one that has made one: ok [B]',
      'asked only: ok ok ok',
      'end one group: ok',
      'its leader: signal 9',
      'who is left: ok [B]', ''
    ].join('\n'))
    expect(result.code).toBe(0)
  }, 60_000)
})
