// `munmap` of a memfd the page's server is behind on waits for the server, without holding every other thread's mapping
// meanwhile (fixtures/own-unmap-lock.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { pageServer } from './support/page-server.js'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

describe('a memfd unmapped while the page\'s server is behind', () => {
  it('holds the thread that unmaps it, and no other thread\'s mmap', async () => {
    const server = pageServer(() => {})
    const result = await runProgram(fixture('own-unmap-lock'), { guestSource, net: false, env: ['ORIVON_MEMFD_OWN=1'], sockets: [server.socket] })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('the unmapping thread waited for the server: yes\nanother thread\'s mmap waited for it too: no\n')
    server.close()
  })
})
