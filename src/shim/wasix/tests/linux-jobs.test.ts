// Job control with a real program (fixtures/linux-jobs.c): a shell's foreground and background in a terminal, and
// posix_spawn's attributes, pidfds and daemon() without one.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { InputQueue } from '../kernel/input.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-jobs', 'asyncify')

/** Types each string once the screen shows what comes before it. */
async function inTerminal (steps: ReadonlyArray<readonly [string, string]>): Promise<RunResult & { screen: string }> {
  const stdin = new InputQueue()
  let screen = ''
  let seen = 0
  let next = 0
  const result = await runProgram(program, {
    guestSource,
    args: ['linux-jobs.wasm', 'shell'],
    terminal: { columns: 80, rows: 24 },
    stdin,
    stdout: (data) => {
      screen += new TextDecoder().decode(data)
      for (let step = steps[next]; step !== undefined; step = steps[next]) {
        const at = screen.indexOf(step[0], seen)
        if (at < 0) return
        seen = at + step[0].length
        next++
        stdin.push(new TextEncoder().encode(step[1]))
      }
    }
  })
  return { ...result, screen }
}

describe('job control in a terminal', () => {
  it('stops the group in front with Ctrl-Z, stops a background reader, brings it back, and ends it with Ctrl-C', async () => {
    const { screen, code } = await inTerminal([
      ['job ready', 'one\r'],
      ['job read one', '\x1a'],
      ['in the background: stopped 21', 'two\r'],
      ['job read two', 'done\r'],
      ['job ready', '\x03']
    ])
    expect(screen).toContain('shell leads 1 1 1\r\n')
    expect(screen).toContain('after Ctrl-Z: stopped 20\r\n')
    expect(screen).toContain('in the background: stopped 21\r\n')
    expect(screen).toContain('in the foreground: exited 3\r\n')
    expect(screen).toContain('after Ctrl-C: killed 2\r\n')
    expect(code).toBe(0)
  }, 60_000)
})

describe('a program without a terminal', () => {
  it('puts a spawned child in a group or a session of its own, and waits on a pidfd', async () => {
    const result = await runProgram(program, { guestSource, args: ['linux-jobs.wasm', 'spawn'] })
    expect(result.stdout).toBe('own group: 0 exited 1\nown session: 0 exited 3\nwith a mask: 0 exited 4\npidfd: 1 0 1\nwaited by pidfd: 0 1\n')
  }, 60_000)

  it('keeps a daemon running after its first process ended', async () => {
    const result = await runProgram(program, { guestSource, args: ['linux-jobs.wasm', 'daemon'] })
    expect(result.stdout).toBe('starting\ndaemon runs on: leads its session 0, parent gone 1\n')
  }, 60_000)
})
