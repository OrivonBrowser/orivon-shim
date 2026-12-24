// Small answers that differed from Linux (fixtures/linux-ours.c). The expected text is what the source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('small answers', () => {
  it('are Linux\'s', async () => {
    expect(await runProgram(fixture('linux-ours', 'asyncify'), { guestSource })).toEqual({
      code: 0,
      signal: null,
      stderr: '',
      stdout: 'core 1\nattributes 0, policy 0\npidfd 0, ended by it 1, then -1 ESRCH 1\nO_PATH -1 EBADF 1\nentropy 0 256\nheld 1\nthen one two\n'
    })
  })
})
