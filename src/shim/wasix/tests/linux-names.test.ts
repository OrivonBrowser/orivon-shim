// The names part of the C library on this host, run by a real program (fixtures/linux-names.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('the names part of the C library', () => {
  it('prints an unheard syslog line to the console at its severity, and answers DNS calls with the host\'s resolver', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const result = await runProgram(fixture('linux-names'), { guestSource, args: ['linux-names.wasm'] })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: 'localhost: 127.0.0.1\nmail server: -1 1\n' })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/: <?.*tag: low on space$/))
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/tag: started$/))
    vi.restoreAllMocks()
  })
})
