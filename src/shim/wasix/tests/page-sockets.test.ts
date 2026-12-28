// A Unix socket path the page serves (fixtures/page-sockets.c): bytes, passed memory files and pipes both ways, and the
// bound on what the server has not taken.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { usesArena } from '../kernel/shared/program.js'
import type { RunningKernel } from '../kernel/kernel.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { pageServer } from './support/page-server.js'
import { scripted } from './support/page-script.js'
import { runProgram } from './support/run-program.js'

const STEP = 65_536
let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

describe.each<FixtureBuild>(['exceptions', 'asyncify', 'dynamic'])('a path the page serves, %s build', (build) => {
  it('carries bytes, memory files and pipes both ways and holds a writer the server does not take from', async () => {
    let kernel: RunningKernel | undefined
    const { server, seen } = scripted(() => [...(kernel as RunningKernel).processes.values()].some((process) => usesArena(process.program)))
    const result = await runProgram(fixture('page-sockets', build), {
      guestSource, net: false, env: ['ORIVON_MEMFD_OWN=1'], sockets: [server.socket], onStart: (made) => { kernel = made }
    })
    expect(result.stderr).toBe('')
    expect(result.stdout.replace(/held after \d+ KiB/, 'held after N KiB')).toBe([
      'path is a socket: 1',
      'mapped, holds: written first',
      'grown, holds: through memory, written first',
      'second mapping reads: seen twice',
      'read of the file: seen twice',
      'memory after write: by write',
      ...(build === 'asyncify' ? ["child has: through memory", "parent keeps: through memory"] : []),
      'after unmapping the file holds: through memory',
      'pipe in: from the server',
      'sent memfd: a keymap, sealed 1',
      'sent pipe read: a pipe of the server',
      'server counted: 1000',
      'mapped longer, holds: drawn and gone',
      'bad read: closed',
      'held after N KiB: EAGAIN',
      'poll while held: 0',
      ''
    ].join('\n'))
    expect(result.code).toBe(0)
    expect(seen).toEqual([
      `unmapped: size ${STEP}, views 0`,
      'mapped: through memory, rewritten false',
      `grown: size ${4 * STEP}, at the end, views 1`,
      'unmapped: through memory',
      'pipe out: from the program',
      'server read: into the server',
      'drawn: drawn and gone',
      'kept: drawn and gone',
      ...(build === 'asyncify' ? ["from the child: the child's last"] : []),
      'written only: size 70012, views 0',
      'asked: never mapped',
      'after release: 0 bytes'
    ])
    server.close()
  })
})

describe('a program that has the arena', () => {
  it('has the server told of the arena\'s views of a passed memfd', async () => {
    const seen: string[] = []
    let pool = 0
    const server = pageServer(({ connection, text, files: [file] }, page) => {
      if (file !== undefined) pool = file.file
      const at = text === 'grown' ? STEP : 0
      seen.push(`${text}: ${page.read(pool, at, at === 0 ? 12 : 10)}, views ${String(page.views.get(pool)?.length)}`)
      page.send(connection, 'seen')
    })
    const result = await runProgram(fixture('page-arena'), { guestSource, net: false, env: ['ORIVON_MEMFD_OWN=1'], sockets: [server.socket] })
    expect(result).toMatchObject({ code: 0, stdout: 'done\n', stderr: '' })
    expect(seen).toEqual(['mapped: in the arena, views 1', 'grown: further on, views 1', 'unmapped: , views 0'])
    server.close()
  })
})
