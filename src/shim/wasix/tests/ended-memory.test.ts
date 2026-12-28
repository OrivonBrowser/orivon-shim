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
    const CHILDREN = 72
    const before = size()
    const sizes: number[] = []
    const watch = setInterval(() => { sizes.push(size() - before) }, 10)
    const program = fixture('thread-side')
    const result = await runProgram(program, { guestSource, files: { 'thread-side.wasm': program }, args: ['thread-side', 'children', String(CHILDREN)], deepStack: false })
    clearInterval(watch)
    expect(result.stdout).toBe('done\n')
    // Each touches 100 MB. Held to the end they would come to 7200, and to half of it on average, a line that climbs. The engine gives
    // them back when it gets to it, so the highest moment says little: on GitHub's Linux it was anything from 650 to 4300.
    const usual = sizes.reduce((sum, one) => sum + one, 0) / sizes.length
    expect(usual).toBeLessThan(CHILDREN * 100 / 4)
  })
})
