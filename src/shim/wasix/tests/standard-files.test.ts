// What a program's descriptors 0, 1 and 2 are (fixtures/standard.c): pipes, as a shell's `a | b` gives them on Linux,
// and character devices where the site shows the program in a terminal.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const expected = readFileSync(fileURLToPath(new URL('fixtures/standard-expected', import.meta.url)), 'utf8')

describe('a program the site gave no terminal', () => {
  it('has pipes for its standard files, which libuv takes for named pipes', async () => {
    const result = await runProgram(fixture('standard'), { guestSource })
    expect(result.stderr).toBe(expected)
    // `send` is for sockets: a pipe answers ENOTSOCK, so nothing is written.
    expect(result.stdout).toBe('')
    expect(result.code).toBe(0)
  })
})

describe('a program in a terminal', () => {
  it('has a terminal for them', async () => {
    const result = await runProgram(fixture('standard'), { guestSource, terminal: { columns: 80, rows: 24 } })
    const lines = [0, 1, 2].map((fd) => `${fd}: isatty 1, character device, UV_TTY\r\n`).join('')
    expect(result.stdout).toContain(lines)
  })
})
