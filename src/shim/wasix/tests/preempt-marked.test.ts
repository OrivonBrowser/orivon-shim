// Which programs get the checks of preempt-checks.ts without being asked (preempt-marked.ts): those that link a timer,
// whose loop then hears it with nothing set in the environment (fixtures/linux-preempt-timer.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { compileRunnable } from '../kernel/programs/prepare.js'
import { WORD_AT } from '../preempt-checks.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const BUILDS = ['exceptions', 'asyncify', 'dynamic'] as const satisfies readonly FixtureBuild[]

async function rewritten (name: string, build: FixtureBuild, asked?: boolean): Promise<boolean> {
  const { module } = await compileRunnable(fixture(name, build), WebAssembly, false, false, false, asked)
  return WebAssembly.Module.exports(module).some((entry) => entry.name === WORD_AT)
}

describe('a program that arms a timer', () => {
  for (const build of BUILDS) {
    it(`is rewritten, and its loop hears the timer (${build})`, async () => {
      expect(await rewritten('linux-preempt-timer', build)).toBe(true)
      let screen = ''
      const result = await runProgram(fixture('linux-preempt-timer', build), { guestSource, stdout: (data) => { screen += new TextDecoder().decode(data) } })
      expect(screen).toContain('caught 14')
      expect(result.code).toBe(0)
    }, 60_000)
  }

  it('is left alone where the family refuses the checks', async () => {
    expect(await rewritten('linux-preempt-timer', 'exceptions', false)).toBe(false)
  })
})

describe('a program that arms none', () => {
  it('is left as it came, and rewritten when asked', async () => {
    expect(await rewritten('linux-preempt-tty', 'exceptions')).toBe(false)
    expect(await rewritten('linux-preempt-tty', 'exceptions', true)).toBe(true)
  })
})
