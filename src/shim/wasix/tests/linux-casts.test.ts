// A program's own calls through a pointer of another type (fixtures/linux-casts.c): run as on Linux where the program is
// and, where a program is started with ORIVON_CALL_CASTS=0, trapped with a line that names it.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const printed = 'exact 2\nextra arguments 5\nno result wanted 3\nno parameter 9\nint to long long -42\nlong long result 1\na pointer for an int 65\n'

describe.each(['exceptions', 'asyncify'] as const)('calls of another type, %s build', (build) => {
  it('run as they do on Linux', async () => {
    const result = await runProgram(fixture('linux-casts', build), { guestSource })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: printed })
  })

  it('trap where ORIVON_CALL_CASTS=0, saying why on the console', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await runProgram(fixture('linux-casts', build), { guestSource, env: ['ORIVON_CALL_CASTS=0'] })
    expect(result.signal).toBe(11)
    expect(result.stderr).toBe('')
    expect(warned.mock.calls.flat().join('\n')).toContain('start the program without ORIVON_CALL_CASTS=0')
    warned.mockRestore()
  })
})
