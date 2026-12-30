// Callbacks of ninety types called through one pointer type (fixtures/many-casts.c): far more than a rewritten module keeps a
// branch for, so most are made by the host when first called. Also one that leaves by longjmp, and one of a type that only a
// library names.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

/**
 * What each callee must print, worked out from its own line of the source: it adds what it is given of 5, 7 and 9, passed as
 * three ints. A number of another kind is given as its bits, as on a 32-bit Linux: a small int read as a float or a double
 * is next to nothing, and so is the low word of a double read as the int that comes back.
 */
function expected (): string {
  const source = readFileSync(fileURLToPath(new URL('./fixtures/many-casts.c', import.meta.url)), 'utf8')
  const lines = [...source.matchAll(/^static (void|int|long long|double) f(\d+)\((.*?)\) \{ seen = /gm)].map(([, result, id, params]) => {
    const kinds = params === 'void' ? [] : (params as string).split(',').map((param) => param.trim())
    const seen = [5, 7, 9].reduce((sum, value, at) => sum + (/^(int|long long)\b/.test(kinds[at] ?? '') ? value : 0), Number(id) * 1000)
    return `${String(id)} ${String(seen)} ${String(result === 'void' || result === 'double' ? 0 : seen)}`
  })
  if (lines.length < 90) throw new Error('the source has too few callees for this test')
  // The last one adds three doubles, each next to nothing: longjmp(0) comes back as 1.
  return [...lines, 'jumped 1', ''].join('\n')
}

describe.each(['exceptions', 'asyncify'] as const)('many types through one pointer, %s build', (build) => {
  it('every one is called, and longjmp leaves through the call', async () => {
    const result = await runProgram(fixture('many-casts', build), { guestSource })
    expect({ code: result.code, signal: result.signal, stdout: result.stdout }).toEqual({ code: 0, signal: null, stdout: expected() })
  })
})

describe('a type that only a library names', () => {
  it('is called by the program that loaded it', async () => {
    const files = { 'far.so': fixture('many-casts', 'shared:far') }
    const result = await runProgram(fixture('many-casts', 'dynamic'), { guestSource, files })
    // far() adds two floats of next to nothing, 7 and 0.5, and the int that comes back holds the bits of that float, 7.5.
    expect({ code: result.code, signal: result.signal, stdout: result.stdout }).toEqual({ code: 0, signal: null, stdout: `${expected()}far 1089470464\n` })
  })
})
