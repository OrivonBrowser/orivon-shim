// Where a program crashed is said on the console when a handler of its own ended it: the program says nothing of it, and
// Linux has the system's log.

import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)
afterEach(() => { vi.restoreAllMocks() })

describe('a program whose own handler has a crash', () => {
  it('has the place of it on the console where the handler ended it by that signal', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await runProgram(fixture('crash-told'), { guestSource, args: ['crash-told'] })
    expect(result).toEqual({ code: null, signal: 11, stdout: 'handler\n', stderr: '' })
    await vi.waitFor(() => { expect(warned).toHaveBeenCalledTimes(1) })
    expect(warned.mock.calls[0]?.[0]).toMatch(/crash-told \(process 1\) ended by SIGSEGV after: RuntimeError: memory access out of bounds[^]*wasm-function/)
  })

  it('has none where the handler ended it well', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await runProgram(fixture('crash-told'), { guestSource, args: ['crash-told', 'leave'] })).toEqual({ code: 0, signal: null, stdout: 'handler\n', stderr: '' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(warned).not.toHaveBeenCalled()
  })
})
