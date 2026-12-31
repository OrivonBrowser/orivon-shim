// The kernel and a thread each look for the other's next word a moment before they sleep (channel.ts): what that must not do
// is hold the kernel's thread, or cost a side that waits long.

import { gunzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createChannel, GuestChannel, KernelChannel, Looks } from '../channel.js'
import './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })
afterEach(() => { vi.restoreAllMocks() })

const toybox = new Uint8Array(gunzipSync(readFileSync(fileURLToPath(new URL('../programs/toybox.wasm.gz', import.meta.url)))))

describe('looking before sleeping', () => {
  const words = new Int32Array(new SharedArrayBuffer(4))

  it('sees a word that changed at once, and is given up where it finds nothing', () => {
    const clock = vi.spyOn(performance, 'now')
    const looks = new Looks()
    expect(looks.for(words, 0, 1)).toBe(true)
    let looked = 0
    for (let round = 0; round < 1000; round++) {
      clock.mockClear()
      expect(looks.for(words, 0, 0)).toBe(false)
      if (clock.mock.calls.length > 0) looked++
    }
    // The first few, then one in sixteen.
    expect(looked).toBeLessThan(75)
    expect(looked).toBeGreaterThan(50)
  })

  it('is not done while another call is worked on, though a call that is written is seen', () => {
    const buffer = createChannel()
    const kernel = new KernelChannel(buffer)
    const clock = vi.spyOn(performance, 'now')
    expect(kernel.ringsSoon(0, () => false)).toBe(false)
    expect(clock).not.toHaveBeenCalled()
    expect(kernel.ringsSoon(0, () => true)).toBe(false)
    expect(clock).toHaveBeenCalled()
    new GuestChannel(buffer, () => {}).post(1, 1, 0, () => {}, () => {})
    expect(kernel.ringsSoon(0, () => false)).toBe(true)
    expect(kernel.begun).toBe(false)
    kernel.takePosted()
    expect(kernel.begun).toBe(true)
    kernel.answer(0)
    expect(kernel.begun).toBe(false)
  })

  it('ends though the clock stands still', () => {
    vi.spyOn(performance, 'now').mockReturnValue(5)
    expect(new Looks().for(words, 0, 0)).toBe(false)
  })

  it('is taken up again once it finds something', () => {
    const looks = new Looks()
    for (let round = 0; round < 100; round++) looks.for(words, 0, 0)
    let found = 0
    for (let round = 0; round < 100; round++) if (looks.for(words, 0, 1)) found++
    expect(found).toBeGreaterThan(80)
  })
})

describe('a program that calls without a pause', () => {
  it('leaves the kernel\'s thread its turns', async () => {
    let calls = 0
    const between: number[] = []
    let turns = 0
    const { signal } = await runProgram(toybox, {
      guestSource,
      args: ['yes'],
      stdout: () => {},
      counted: () => { calls++ },
      onStart: (kernel) => {
        const turn = (): void => {
          if (calls > 0 && ++turns > 10) between.push(calls)
          calls = 0
          if (turns < 500) setImmediate(turn)
          else kernel.close()
        }
        setImmediate(turn)
      }
    })
    expect(signal).toBe(9)
    between.sort((a, b) => a - b)
    expect(between.length).toBeGreaterThan(400)
    // Two takes of sixteen calls at most, one for each port the turns go through, and what a wake begins. A computer that is busy gives a turn now and then some takes more, never without end.
    expect(between[Math.floor(between.length * 0.95)]).toBeLessThan(80)
    expect(between.at(-1)).toBeLessThan(400)
  })
})
