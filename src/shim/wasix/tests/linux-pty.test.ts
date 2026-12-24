// Terminals a program makes, run by real programs (fixtures/linux-pty.c): making one, the line discipline, reading out of
// line mode, and another program on the other end. Each expected text is what the same source prints on Linux. The page's
// terminal answers the same `ioctl`s: fixtures/signals.c runs it.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const expected = (name: string): string => readFileSync(fileURLToPath(new URL(`./fixtures/pty-expected/${name}.txt`, import.meta.url)), 'utf8')

const CASES: ReadonlyArray<[string, string, FixtureBuild]> = [
  ['open', 'opens both ends, names them, and answers what can be asked of each', 'exceptions'],
  ['lines', 'edits, echoes and processes output as Linux does', 'exceptions'],
  ['raw', 'reads by VMIN and VTIME, in packet mode, and until an end closes', 'exceptions'],
  ['session', 'runs a program on forkpty: signals, a new size, a password and the end', 'asyncify']
]

describe('a pseudo terminal', () => {
  for (const [name, does, build] of CASES) {
    it(does, async () => {
      const result = await runProgram(fixture('linux-pty', build), { guestSource, args: ['linux-pty.wasm', name] })
      expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: expected(name) })
    })
  }
})
