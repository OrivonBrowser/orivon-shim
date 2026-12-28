// A program killed at any point of passing files to the page's server (fixtures/page-killed.c): the server hears the end of
// each connection, what was drawn is still in the file it holds, and every pipe that reached it ends.

import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { drain, pageServer } from './support/page-server.js'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

it('leaves nobody waiting and nothing drawn lost', async () => {
  const pipes: Array<Promise<string>> = []
  const drawn = new Set<string>()
  const server = pageServer(({ connection, text, files: [file] }, page) => {
    page.post({ type: 'taken', connection, bytes: text.length })
    if (file?.kind === 'memory') {
      drawn.add(page.read(file.file, 0, 5))
      page.post({ type: 'release', file: file.file })
    } else if (file?.kind === 'pipe') pipes.push(drain(file.port))
  })
  const result = await runProgram(fixture('page-killed', 'asyncify'), { guestSource, net: false, env: ['ORIVON_MEMFD_OWN=1'], sockets: [server.socket] })
  expect(result).toMatchObject({ code: 0, stdout: 'done\n', stderr: '' })
  const numbers = (type: string): number[] => server.heard.flatMap((message) => message.type === type && 'connection' in message ? [message.connection] : []).sort((a, b) => a - b)
  expect(numbers('open').length).toBeGreaterThan(6)
  expect(numbers('close')).toEqual(numbers('open'))
  expect([...drawn]).toEqual(['drawn'])
  // Killed before it wrote, a program leaves a pipe that ends with nothing in it.
  for (const said of await Promise.all(pipes)) expect(['said', '']).toContain(said)
  expect(pipes.length).toBeGreaterThan(6)
  server.close()
})
