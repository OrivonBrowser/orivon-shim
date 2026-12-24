// What a program sets of a file (fixtures/linux-meta.c) is kept across visits, in the records the Node side of the shim
// reads. Each expected text is what the same source prints on Linux.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseRecord } from '../../fs/link-store.js'
import { LINK_DIR } from '../../fs/store-keys.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-meta-'))
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const run = async (name: string): Promise<RunResult> =>
  await runProgram(fixture('linux-meta'), { guestSource, dir, args: ['linux-meta.wasm', name] })

const records = (): unknown[] => readdirSync(join(dir, LINK_DIR)).filter((name) => name.startsWith('m'))
  .map((name) => parseRecord(readFileSync(join(dir, LINK_DIR, name))))

describe('a file\'s metadata', () => {
  it('is set, read back by the next program, and left where Node programs read it', async () => {
    expect(await run('set')).toEqual({ code: 0, signal: null, stderr: '', stdout: `made 600 mine 1
chmod ok
times ok
xattr ok
link ok
chown ok EPERM
` })
    expect((await run('get')).stdout).toBe('mode 751 links 2\ntimes 1000.000000005 2000.000000006\nxattr 1 v\n')
    expect(records()).toContainEqual(expect.objectContaining({ record: expect.objectContaining({ mode: 0o751, xattrs: { 'user.tag': 'dg==' } }) }))
  })

  it('refuses what a mode forbids', async () => {
    expect((await run('denied')).stdout).toBe('open EACCES access EACCES\nnew name EACCES\n')
  })
})
