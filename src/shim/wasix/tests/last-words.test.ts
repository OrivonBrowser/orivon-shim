// What the host says of a program is heard before the program's end is told, however late a Worker's messages come: a thread's calls
// go by shared memory and overtake them, and a Worker that is ended takes with it what nobody has heard yet.

import esbuild from 'esbuild'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) as string }, 30_000)
afterEach(() => { vi.restoreAllMocks() })

/** The lines on the console at the moment the end of the program is told. */
async function told (name: string, args: readonly string[], messagesLateMs: number, build?: FixtureBuild): Promise<{ readonly status: unknown, readonly lines: readonly string[] }> {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { code, signal } = await runProgram(fixture(name, build), { guestSource, args: [name, ...args], messagesLateMs })
  return { status: signal === null ? code : -signal, lines: warned.mock.calls.map(([line]) => String(line)) }
}

it.each([0, 50, 400])('every refusal, with messages %i ms late', async (late) => {
  for (const build of ['exceptions', 'asyncify'] as const) {
    vi.restoreAllMocks()
    const { status, lines } = await told('code-install', ['rules'], late, build)
    expect([status, lines.length], build).toEqual([0, 15])
  }
})

it.each([0, 50, 400])('where a program crashed, with messages %i ms late', async (late) => {
  expect(await told('program', ['trap'], late)).toEqual({ status: -6, lines: [expect.stringMatching(/ended by SIGABRT after: RuntimeError: unreachable/)] })
  vi.restoreAllMocks()
  expect(await told('crash-told', [], late)).toEqual({ status: -11, lines: [expect.stringMatching(/ended by SIGSEGV after: RuntimeError: memory access out of bounds/)] })
})
