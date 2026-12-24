// The folders a program's paths are resolved from: out of the sight of a program built with a library that asks for that,
// at 3, 4 and 5 for one built with the published library, whichever of the two started it (fixtures/folders.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const asking = fixture('folders')
const published = fixture('folders', 'published')

describe('a first file is number 3 where the folders are out of sight', () => {
  it.each(['exec', 'spawn'])('across %s between the two libraries, both ways', async (how) => {
    for (const [first, numbers] of [[asking, [3, 6, 4, 7]], [published, [6, 3, 7, 4]]] as const) {
      const [a, b] = first === asking ? ['/asking', '/published'] : ['/published', '/asking']
      const result = await runProgram(first, {
        guestSource,
        args: [a, how, b, a, b],
        files: { file: 'x', asking, published }
      })
      expect(result.stdout).toBe(numbers.map((fd) => `opens at ${fd}, paths 0\n`).join(''))
    }
  })
})
