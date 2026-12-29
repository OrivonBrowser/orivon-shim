// Memory of a program's own above 3 GiB (fixtures/high-memory.c): the library asks the kernel of it, as it does of the arena.
// The expected text is what the same source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

it('drops, writes out and shrinks memory above 3 GiB as any other', async () => {
  expect(await runProgram(fixture('high-memory'), { guestSource, args: ['high-memory.wasm'] })).toEqual({ code: 0, signal: null, stderr: '', stdout: 'p != MAP_FAILED 1\nmadvise(p, 65536, MADV_DONTNEED) 0\np[0] 0\np[70000] 1\nmadvise(p, 1 << 20, MADV_DONTNEED) 0\np[70000] 0\np[1 << 20] 1\nmadvise(p, 1 << 20, MADV_WILLNEED) 0\nmsync(p, 65536, MS_SYNC) 0\nmremap(p + (2 << 20), 1 << 20, 65536, 0) == p + (2 << 20) 1\nmunmap(p, n) 0\n' })
})
