// The socket calls of the door, run by a real program (fixtures/linux-sockets.c). Each expected text is what the same
// source prints on Linux, built with the system's compiler.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('the Linux socket calls', () => {
  it.each(['unix', 'control', 'options', 'datagrams', 'netlink', 'interfaces'])('answers %s as Linux does', async (part) => {
    const expected = readFileSync(new URL(`fixtures/linux-sockets-expected/${part}.txt`, import.meta.url), 'utf8')
    const result = await runProgram(fixture('linux-sockets', 'asyncify'), { guestSource, args: ['linux-sockets.wasm', part] })
    // A recorded text ends with the status the program ended with.
    expect(`${result.stdout}exit ${result.code}\n`).toBe(expected)
  }, 30_000)
})
