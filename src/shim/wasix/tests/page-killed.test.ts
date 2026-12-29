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

/** One run of the program, which kills twelve children. How many of them had connected, and how many pipes they had passed. */
async function killed (): Promise<{ readonly opened: number, readonly passed: number }> {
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
  // The program's end is told by another way than the port, and may be heard first. The answer to a question comes behind all that
  // was posted before it, so a `close` that is missing now was not said when the program ended. Nobody answers where no child connected.
  if (server.heard.length > 0) await server.ask(0, 0, 0)
  expect(result).toMatchObject({ code: 0, stdout: 'done\n', stderr: '' })
  const numbers = (type: string): number[] => server.heard.flatMap((message) => message.type === type && 'connection' in message ? [message.connection] : []).sort((a, b) => a - b)
  expect(numbers('close')).toEqual(numbers('open'))
  for (const what of drawn) expect(what).toBe('drawn')
  // Killed before it wrote, a program leaves a pipe that ends with nothing in it.
  for (const said of await Promise.all(pipes)) expect(['said', '']).toContain(said)
  server.close()
  return { opened: numbers('open').length, passed: pipes.length }
}

it('leaves nobody waiting and nothing drawn lost', async () => {
  // On a busy computer few children get far before they are killed, so the program runs until enough of them have.
  let opened = 0
  let passed = 0
  while (opened <= 6 || passed <= 6) {
    const run = await killed()
    opened += run.opened
    passed += run.passed
  }
})
