// Who a program runs as, run by a real program (fixtures/linux-identity.c): the user of os.userInfo(), and a mask, a
// session and a process group that a child starts with.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { USER } from '../../user.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('the identity calls', () => {
  it('answers one ordinary user, and copies it to a child', async () => {
    const { uid, gid } = USER
    expect(await runProgram(fixture('linux-identity', 'asyncify'), { guestSource, args: ['linux-identity.wasm'] })).toEqual({ code: 0, signal: null, stderr: '', stdout: `ids: ${uid} ${uid} ${gid} ${gid}
saved: ${uid} ${gid}
groups: 1 1
groups of -1: -1 1
umask: 022 then 027
leads its session and group: 0 1 0 1
of no process: 1 1
child: umask 027, session and group 0 1, user ${uid}
parent's mask kept: 027
` })
  })
})
