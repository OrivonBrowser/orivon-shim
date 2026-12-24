// What the host makes up, read by a real program (fixtures/linux-proc.c): /proc, /sys, /etc, the time zones, and what
// the C library asks of the computer, with the computer's numbers handed in.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const machine = { processors: 3, memory: 2 * 1024 ** 3, timeZone: 'Europe/Rome', hostname: 'site.example' }

describe('the files and calls about the computer', () => {
  it('answers as Linux does, from the numbers the page has', async () => {
    const result = await runProgram(fixture('linux-proc'), { guestSource, args: ['linux-proc.wasm'], machine })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: `uname: Linux site.example wasm32
memory: 2048 MiB, 32768 pages
processors: 3, in cpuinfo 3, in stat 3
sys: 0-2
meminfo: 1
zone: Europe/Rome
local: 2025-07-15 14:00:00 CEST +0200
named: 2025-07-15 08:00:00 EDT -0400
user: user 1
os: 1
status: 1
self: 1
certificates: 1
terminfo: 0
shadow: 1
hosts: 127.0.0.1\tlocalhost
127.0.1.1\tsite.example
::1\tlocalhost ip6-localhost ip6-loopback
ff02::1\tip6-allnodes
ff02::2\tip6-allrouters
cpumap: 00000007
memory block: 8000000
memory15: online
memory16: (absent)
vmstat: 1
slabinfo: 1
smaps: 1
locks: 1
` })
  }, 60_000)

  it('shows a site its own file in place of the host\'s', async () => {
    const result = await runProgram(fixture('linux-proc'), { guestSource, args: ['linux-proc.wasm'], machine, files: { 'etc/hosts': 'mine\n' } })
    expect(result.stdout).toContain('hosts: mine\n')
  }, 60_000)
})
