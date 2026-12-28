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

/** What each callee must print, worked out from its own line of the source: it adds what it is given of 5, 7 and 9. */
function expected (): string {
  const source = readFileSync(fileURLToPath(new URL('./fixtures/many-casts.c', import.meta.url)), 'utf8')
  const lines = [...source.matchAll(/^static (void|int|long long|double) f(\d+)\((.*?)\) \{ seen = /gm)].map(([, result, id, params]) => {
    const count = params === 'void' ? 0 : (params as string).split(',').length
    const seen = Number(id) * 1000 + [5, 7, 9].slice(0, count).reduce((sum, value) => sum + value, 0)
    return `${String(id)} ${String(seen)} ${String(result === 'void' ? 0 : seen)}`
  })
  if (lines.length < 90) throw new Error('the source has too few callees for this test')
  return [...lines, 'jumped 6', ''].join('\n')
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
    expect({ code: result.code, signal: result.signal, stdout: result.stdout }).toEqual({ code: 0, signal: null, stdout: `${expected()}far 21\n` })
  })
})
