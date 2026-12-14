// The callback of `crypto.pbkdf2` and `crypto.randomInt`, which Node calls from its event loop: what it throws is the
// process's uncaught exception (`process.on('uncaughtException')`). A page reports a throw of a bare microtask to
// the window's 'error' event alone, so each case holds that the throw left through `process.nextTick`
// (../../tests/support/uncaught-capture.ts's `windowOnly`, ../../uncaught.ts).

import { describe, it } from 'vitest'
import { pbkdf2, randomInt } from '../crypto.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'

describe('crypto callbacks', () => {
  it('pbkdf2: a callback that throws is the process\'s uncaught exception', async () => {
    const capture = await capturing(async () => {
      pbkdf2('password', 'salt', 10, 16, 'sha256', () => { throw new Error('pbkdf2 callback threw') })
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expectUncaught(capture, ['pbkdf2 callback threw'])
  })

  it('randomInt: a callback that throws is the process\'s uncaught exception', async () => {
    const capture = await capturing(() => { randomInt(10, () => { throw new Error('randomInt callback threw') }) })
    expectUncaught(capture, ['randomInt callback threw'])
  })
})
