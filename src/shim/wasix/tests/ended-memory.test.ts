// An ended program's memory is given back: the process of the host is the only place that can be seen.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'
import { collectNow, collectSoon } from '../collect.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const size = (): number => process.memoryUsage().rss / 2 ** 20

describe('the memory of programs that have ended', () => {
  it.each([['soon', collectSoon], ['now', collectNow]])('is asked back without using any: %s', async (_, collect) => {
    const before = size()
    let most = before
    for (let round = 0; round < 12; round++) {
      collect()
      await new Promise((resolve) => setTimeout(resolve, 10))
      most = Math.max(most, size())
    }
    expect(most - before).toBeLessThan(200)
  })

  it('is given back, so that children that use much of it do not add up', async () => {
    const before = size()
    let most = before
    const watch = setInterval(() => { most = Math.max(most, size()) }, 10)
    const program = fixture('thread-side')
    const result = await runProgram(program, { guestSource, files: { 'thread-side.wasm': program }, args: ['thread-side', 'children', '24'], deepStack: false })
    clearInterval(watch)
    expect(result.stdout).toBe('done\n')
    // Twenty-four children of 100 MB held at once would be 2400 more. A system may take its time to count one as gone. Linux takes
    // less: 140 on an idle computer and 550 on a busy one, and up to 1250 on either where the engine is asked too weakly.
    expect(most - before).toBeLessThan(process.platform === 'linux' ? 800 : 1200)
  })
})
