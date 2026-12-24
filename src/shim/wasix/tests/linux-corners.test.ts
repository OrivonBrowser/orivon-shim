// Corners of calls (fixtures/linux-corners.c): a working folder renamed or removed under a program, times before 1970,
// a second connect, a removed file that is still watched, and others. Each expected text is what Linux prints.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-corners-'))
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const prints = async (name: string): Promise<string> =>
  (await runProgram(fixture('linux-corners', 'asyncify'), { guestSource, dir, args: ['linux-corners.wasm', name] })).stdout

const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  folder: ['rename ok', 'create after ok', 'named anew', 'child renames ok', 'parent finds it ok', 'remove it ok', 'cwd of a removed folder ENOENT'],
  times: ['-1.500000000 -100.000000001', 'accept O_PATH EBADF', 'from proc EXDEV'],
  sockets: ['connect EINPROGRESS', 'again ECONNREFUSED', 'connect EINPROGRESS', 'again ECONNABORTED'],
  sizes: ['past 2^31 EINVAL', 'past the limit EPERM', 'of the group 2', 'real time EPERM'],
  events: ['event 4', 'event 1', 'event 4', 'watch 1 mask 5'],
  threads: ['while the first thread waits S', 'cloned with a word', 'exit 7']
}

describe('corners of calls', () => {
  it.each(Object.keys(EXPECTED))('%s', async (name) => {
    expect(await prints(name)).toBe(`${EXPECTED[name]?.join('\n')}\n`)
  }, 30_000)
})
