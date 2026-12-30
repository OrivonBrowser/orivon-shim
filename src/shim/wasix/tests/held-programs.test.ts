// Programs over what is held between them and the site's store: files called at random by two processes of four threads,
// which hand the turn on by memory alone, and a shipped file read by threads that share its descriptors.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { servedFilesFs } from '../../worker/served-files-fs.js'
import { shareBytes } from '../shared-bytes.js'
import { fakeLocks } from './support/fake-locks.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

/** SHA-256 of `log.0` and `log.1` one after the other, by seed, as the same source built by Linux's own compiler writes them (`FILE_MODEL=<that program>` compares with it anew). */
const LINUX: Readonly<Record<string, string>> = {
  1: '9a4d06c10f7bf2213756c57d2aa174ed6bd005acdf7c1fb716881ffb0c37ca1c',
  7: 'c44875071d7dd508d78ebd40ea37c190e8407478fa4397a0477a66b78cc335f6',
  12: '60d4fff41dcf90027c54622bc01f6f40c2ab19c8e308258338ebe9192c0f2dd5',
  14: 'fdade1e970599cecaba61abafa72670c5979a0bebb1ab7b560336103fad30976',
  32: 'dce81978ad633251f961c54750818561eff7568ccaea2ec527b206cebb547452',
  63: '01169c703a3d7b3c26ecb80de6fe51f487f749cb04dc55b463b15877e2faa71b',
  71: '1b7a0bf98c81802f92d34d937d2ecb178dbc3d7ac5d5d5cdada74bb01d7fff0e',
  76: '1a892f3d90df8ab6fb32941afee9cb52dfed85728e6293101e91ea47f3a41d6c'
}

it.each(Object.keys(LINUX))('files called at random answer as on Linux: seed %s', async (seed) => {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-file-model-'))
  const logs = (root: string): string => createHash('sha256').update(readFileSync(join(root, 'w/log.0'))).update(readFileSync(join(root, 'w/log.1'))).digest('hex')
  try {
    const native = process.env['FILE_MODEL']
    if (native !== undefined) {
      const linux = mkdtempSync(join(tmpdir(), 'orivon-file-model-'))
      execFileSync(native, [seed, '250'], { cwd: linux })
      expect(logs(linux)).toBe(LINUX[seed])
      rmSync(linux, { recursive: true })
    }
    expect(await runProgram(fixture('file-model'), { guestSource, dir, net: false, locks: fakeLocks().manager, args: ['file-model', seed, '250'] })).toMatchObject({ code: 0, stdout: '' })
    expect(logs(dir)).toBe(LINUX[seed])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // A seed that ran out of time would run on beside the next, over the one store of this realm, and spoil its files.
}, 300_000)

it('a shipped file is read once by threads that share a descriptor, and no other is moved by one closed in the middle', async () => {
  const bytes = shareBytes(Uint8Array.from({ length: 300_000 }, (_, n) => (n * 7 + (n >> 8)) & 255))
  const result = await runProgram(fixture('shared-descriptors'), { guestSource, net: false, over: (fs) => servedFilesFs(fs, [{ path: 'app.bin', bytes }], '.') as never, args: ['shared-descriptors', '/app.bin'] })
  expect(result).toMatchObject({ code: 0, stdout: 'child right\nok\nexec right\n' })
})
