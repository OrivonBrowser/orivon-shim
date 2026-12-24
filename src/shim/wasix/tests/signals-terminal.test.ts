// The terminal a site shows a program in (fixtures/signals.c): line editing, echo, the modes a program sets, Ctrl-C,
// a new size. The output of the same program under Wasmer in a terminal is what each case expects.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { InputQueue } from '../kernel/input.js'
import type { RunningKernel } from '../kernel/kernel.js'
import { terminalOf } from '../kernel/terminal.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('signals')

interface Step {
  /** Done once the screen shows this. */
  readonly after: string
  readonly type?: string
  readonly act?: (kernel: RunningKernel) => void
}

/** Runs a case in a 100 by 30 terminal, taking each step in turn. */
async function terminal (mode: string, steps: readonly Step[] = []): Promise<RunResult & { screen: string }> {
  const stdin = new InputQueue()
  let screen = ''
  let next = 0
  let kernel: RunningKernel | undefined
  const result = await runProgram(program, {
    guestSource,
    args: ['signals.wasm', mode],
    terminal: { columns: 100, rows: 30 },
    stdin,
    onStart: (started) => { kernel = started },
    stdout: (data) => {
      screen += new TextDecoder().decode(data)
      for (let step = steps[next]; step !== undefined && screen.includes(step.after); step = steps[next]) {
        next++
        if (step.type !== undefined) stdin.push(new TextEncoder().encode(step.type))
        else if (kernel !== undefined) step.act?.(kernel)
      }
    }
  })
  return { ...result, screen }
}

describe('a program in a terminal', () => {
  it('sees a terminal on 0, 1 and 2, of the size the site gave, in line mode with echo', async () => {
    expect((await terminal('tty')).screen).toBe('isatty 1 1 1\r\ntty 0 100 30 800 600 in1 out1 err1 echo1 line1\r\nwinsize 0 100 30\r\nmodes 0 icanon1 echo1\r\n')
  })

  it('edits a line: DEL, Ctrl-U, Ctrl-W and Ctrl-D', async () => {
    const { screen } = await terminal('lines', [
      { after: 'ready\r\n', type: 'ab\x7fc\rxy\x15z\rone two\x17three\rpar\x04' },
      { after: 'got 3: 70 61 72\r\n', type: '\x04' }
    ])
    expect(screen).toContain('ab\b \bc\r\n')
    expect(screen).toContain('got 3: 61 63 0a\r\n')
    expect(screen).toContain('xy\b \b\b \bz\r\n')
    expect(screen).toContain('got 2: 7a 0a\r\n')
    expect(screen).toContain('got 10: 6f 6e 65 20 74 68 72 65 65 0a\r\n')
    expect(screen).toMatch(/got 3: 70 61 72\r\nend 0\r\n$/)
  })

  it('takes Ctrl-C as SIGINT, which ends a program with no handler', async () => {
    const result = await terminal('lines', [{ after: 'ready\r\n', type: 'ab\x03' }])
    expect(result).toMatchObject({ code: null, signal: 2 })
    expect(result.screen).toContain('ab^C')
  })

  it('leaves out the echo when the program turns it off', async () => {
    const { screen } = await terminal('secret', [{ after: 'ready\r\n', type: 'secret\r' }])
    expect(screen).toBe('ready\r\ngot 7: 73 65 63 72 65 74 0a\r\n')
  })

  it('passes each byte through in raw mode, a carriage return as it is', async () => {
    // One key at a time, as they are typed.
    const { screen } = await terminal('raw', [
      { after: 'echo0 line0', type: 'a' },
      { after: 'got 1: 61', type: '\r' },
      { after: 'got 1: 0d', type: '\x04' },
      { after: 'got 1: 04', type: 'q' }
    ])
    // cfmakeraw takes OPOST away too, so a line feed stays a line feed, as on Linux.
    expect(screen).toBe('tty 0 100 30 800 600 in1 out1 err1 echo0 line0\ngot 1: 61\ngot 1: 0d\ngot 1: 04\ngot 1: 71\n')
  })

  it('tells a program of a new size with SIGWINCH', async () => {
    const { screen } = await terminal('winch', [{ after: 'ready\r\n', act: (kernel) => { terminalOf(kernel)?.resize({ columns: 120, rows: 40 }) } }])
    expect(screen).toBe('ready\r\ntty 0 120 40 800 600 in1 out1 err1 echo1 line1\r\n')
  })

  it('says without one that there is none, and Linux\'s ENOTTY for its size and modes', async () => {
    const result = await runProgram(program, { guestSource, args: ['signals.wasm', 'tty'] })
    expect(result.stdout).toBe('isatty 0 0 0\ntty 0 80 25 800 600 in0 out0 err0 echo0 line0\nwinsize -1 0 0\nmodes -1 icanon0 echo0\n')
  })
})
