// A program may put a file of its own on the number of a folder it started with (`exec 3<file`) and close it, and paths
// go on being resolved in the folder; and a program that cannot be run is refused with its errno (fixtures/preopen-numbers.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('preopen-numbers', 'published')
const run = async (what: string): Promise<RunResult> =>
  await runProgram(program, {
    guestSource,
    args: ['/preopen-numbers.wasm', what],
    files: { file: 'alpha\nbeta\n', 'preopen-numbers.wasm': program, 'cut.wasm': program.subarray(0, 100) }
  })

describe('the numbers of the folders a program built with the published library starts with', () => {
  it('hold the file the program puts there, in it and in a child, and give the folder back when it is closed', async () => {
    const held = [3, 4, 5].flatMap((fd) => [`dup2 onto ${fd}: ok`, `read ${fd}: ok alpha`, 'held: absolute ok, relative ok'])
    const closed = [3, 4, 5].flatMap((fd) => [`close ${fd}: ok`, `read ${fd}: Is a directory `])
    expect((await run('preopens')).stdout.split('\n')).toEqual([
      ...held,
      'read 3: ok alpha', 'in a child: absolute ok, relative ok',
      ...closed,
      'closed: absolute ok, relative ok',
      'next file above the folders: yes',
      ''
    ])
  })
})

describe('a program that cannot be compiled', () => {
  it('is Exec format error to the program that starts it', async () => {
    const result = await run('broken')
    expect(result.stdout).toBe('posix_spawn: Exec format error\nexecv: Exec format error\n')
    expect(result.code).toBe(0)
  })

  it('is refused with the reason of the engine when it is the program the site starts', async () => {
    await expect(runProgram(program.subarray(0, 100), { guestSource })).rejects.toMatchObject({ errno: 45, message: expect.stringMatching(/section|module|end/i) })
  })
})
