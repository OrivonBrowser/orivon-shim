// The Linux file calls of the door, run by a real program (fixtures/linux-files.c). Each expected text is what the
// same source prints on Linux (`swap`'s last refusal apart), built with the system's compiler.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (name: string): Promise<RunResult> =>
  await runProgram(fixture('linux-files'), { guestSource, args: ['linux-files.wasm', name] })

describe('the Linux file calls', () => {
  it('reports space, and refuses what is not there', async () => {
    expect(await run('space')).toEqual({ code: 0, signal: null, stderr: '', stdout: `statfs: 0
sane: 1
statfs folder: 0
statfs missing: ENOENT
statfs under a file: ENOTDIR
fstatfs: 0
fstatfs closed: EBADF
` })
  })

  it('has /dev/fd and the standard names as links, and links a link itself', async () => {
    expect(await run('links')).toEqual({ code: 0, signal: null, stderr: '', stdout: `/dev/fd: link 1 to /proc/self/fd
/dev/fd/9: link 1
/dev/stdin: link 1
through it: abc
nofollow: 1
link of a link: 0
bound: 0
a socket is no folder: 1
both: 1
` })
  })

  it('extends a file and punches holes of zeros', async () => {
    expect(await run('allocate')).toEqual({ code: 0, signal: null, stderr: '', stdout: `inside: 0
file: 8 'abcdefgh'
extend: 0
file: 12 'abcdefgh....'
punch: 0
file: 12 'a...efgh....'
punch past the end: 0
file: 12 'a...efgh....'
punch alone: EOPNOTSUPP
no length: EINVAL
negative offset: EINVAL
read only: EBADF
folder: EBADF
pipe: ESPIPE
pipe's reading end: EBADF
closed: EBADF
punch when appending: 0
file: 12 'a.....gh....'
` })
  })

  it('moves a name without replacing what has the new one', async () => {
    expect(await run('rename')).toEqual({ code: 0, signal: null, stderr: '', stdout: `onto a file: EEXIST
a: 3 'one'
b: 3 'two'
onto itself: EEXIST
to a new name: 0
a: ENOENT
c: 3 'one'
missing source: ENOENT
d: ENOENT
into nowhere: ENOENT
folder onto a folder: EEXIST
folder to a new name: 0
from a folder's number: 0
moved/in: 3 'one'
plain replaces: 0
b: 3 'one'
both flags: EINVAL
unknown flag: EINVAL
` })
  })

  // The answers of the same program on ext4; 217 is the sysroot's ENODATA.
  it('keeps user attributes with the file', async () => {
    expect(await run('attributes')).toEqual({ code: 0, signal: null, stderr: '', stdout: `set: 0
lset: EEXIST
fset: 0
get: 1
lget: 1
fget: 1
list: 7
llist: 7
flist: 7
remove: 0
lremove: errno 217
fremove: errno 217
bad flags: EINVAL
empty name: ERANGE
long name: ERANGE
set missing: ENOENT
list missing: ENOENT
fget closed: EBADF
flist closed: EBADF
` })
  })

  it('swaps two names, takes room asked for past the end, and moves no bytes to close a gap', async () => {
    expect((await run('swap')).stdout).toBe("exchange: 0\na: 3 'two'\nb: 3 'one'\nreserve past the end: 0\ncollapse: EOPNOTSUPP\na: 3 'two'\n")
  })
})
