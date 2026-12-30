// What a Unix socket's path refuses (fixtures/linux-socket-paths.c), in the site's files and in a folder held in memory, and
// which ports an ordinary user may bind (fixtures/linux-low-ports.c).
// The expected text is what the same source prints on Linux, built with the system's compiler, as an ordinary user.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a Unix socket by its path', () => {
  it.each(['/orivon/app', '/tmp'])('is refused in %s as its mode says', async (folder) => {
    const expected = readFileSync(new URL('fixtures/linux-socket-paths-expected.txt', import.meta.url), 'utf8')
    const { stdout } = await runProgram(fixture('linux-socket-paths'), { guestSource, args: ['linux-socket-paths.wasm', folder] })
    expect(stdout).toBe(`in ${folder}\n${expected}`)
  }, 30_000)
})

it('binds a low port as /proc/sys/net/ipv4/ip_unprivileged_port_start says', async () => {
  const { stdout } = await runProgram(fixture('linux-low-ports'), { guestSource })
  expect(stdout).toBe('port 1 as the setting says: 1\nport 1023 as the setting says: 1\nport 40123: Success\n')
}, 30_000)
