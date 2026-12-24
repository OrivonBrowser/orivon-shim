// A file removed while open and another made under its name (fixtures/linux-serve-data.c): two numbers and two sets of
// locks, as a database that keys its files by (st_dev, st_ino) needs. The expected text is what Linux prints.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

// The same program also reads ten megabytes in one pread.
describe('a file made where a removed one is still open', () => {
  it('has its own inode number and its own locks', async () => {
    expect(await runProgram(fixture('linux-serve-data', 'asyncify'), { guestSource })).toEqual({
      code: 0,
      signal: null,
      stderr: '',
      stdout: 'lock old 0\nsame file 0, name is the new one 1, links 0 1\nchild lock new 0\nwrite 1 pread 1\n'
    })
  })
})
