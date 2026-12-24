// When a family gets the checks of preempt-checks.ts, and that a program that only computes in a terminal ends on ^C
// with nothing set (fixtures/linux-preempt-tty.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { asksForPreemption } from '../preempt-checks.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('who gets the checks', () => {
  it('is a family started in a terminal', () => { expect(asksForPreemption([], true)).toBe(true) })
  it('is left to each program elsewhere', () => { expect(asksForPreemption([], false)).toBeUndefined() })
  it('is decided by ORIVON_PREEMPT=1 or =0', () => {
    expect(asksForPreemption(['ORIVON_PREEMPT=1'], false)).toBe(true)
    expect(asksForPreemption(['ORIVON_PREEMPT=0'], true)).toBe(false)
  })
  it('is decided by the last of two', () => {
    expect(asksForPreemption(['ORIVON_PREEMPT=1', 'ORIVON_PREEMPT=0'], true)).toBe(false)
    expect(asksForPreemption(['ORIVON_PREEMPT=0', 'ORIVON_PREEMPT=1'], false)).toBe(true)
  })
})

/** Runs the program in a terminal and types ^C once it computes. */
async function interrupted (build: 'exceptions' | 'asyncify', env: string[] = []): Promise<{ screen: string, code: number | null, signal: number | string | null }> {
  const stdin = new InputQueue()
  let screen = ''
  let typed = false
  const result = await runProgram(fixture('linux-preempt-tty', build), {
    guestSource,
    env,
    stdin,
    terminal: { columns: 80, rows: 24 },
    stdout: (data) => {
      screen += new TextDecoder().decode(data)
      // After the write of that line has returned, so that only the loop can take the signal.
      if (!typed && screen.includes('computing')) { typed = true; setTimeout(() => { stdin.push(new TextEncoder().encode('\x03')) }, 500) }
    }
  })
  return { screen, code: result.code, signal: result.signal }
}

describe('^C to a loop without calls in a terminal', () => {
  for (const build of ['exceptions', 'asyncify'] as const) {
    it(`reaches its handler (${build})`, async () => {
      const result = await interrupted(build)
      expect(result.screen).toContain('caught 2')
      expect(result.code).toBe(0)
    }, 60_000)
  }

  it('ends the program only after a while with ORIVON_PREEMPT=0', async () => {
    const result = await interrupted('exceptions', ['ORIVON_PREEMPT=0'])
    expect(result.screen).not.toContain('caught')
    expect(result.signal).not.toBeNull()
  }, 60_000)
})
