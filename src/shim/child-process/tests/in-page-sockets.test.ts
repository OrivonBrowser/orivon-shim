// `inPage.sockets`: the option as `spawn` checks it, and a program in a Worker of its own reaching the page's server
// through it (../../wasix/tests/fixtures/page-sockets.c), as in a tab.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { scripted } from '../../wasix/tests/support/page-script.js'
import { spawn } from '../index.js'
import { openPage, removeSite, served, setUpSite, sha256 } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const program = fixture('page-sockets')

beforeAll(async () => {
  await setUpSite()
  served.set('/page-sockets.wasm', program)
}, 60_000)
afterAll(removeSite)
afterEach(() => { vi.unstubAllGlobals() })

const start = (sockets: unknown): unknown => spawn('/page-sockets.wasm', [], { inPage: { sha256: sha256(program), sockets: sockets as never } })

describe('inPage.sockets', () => {
  it('is checked at the call', () => {
    const { port1: port } = new MessageChannel()
    for (const sockets of [
      'no list', [null], [{ path: 'relative', port }], [{ path: '/a/../b', port }], [{ path: `/${'long'.repeat(40)}`, port }],
      [{ path: '/a', port: {} }], [{ path: '/a', port }, { path: '/a', port }], Array.from({ length: 17 }, (_, at) => ({ path: `/${at}`, port }))
    ]) expect(() => start(sockets), JSON.stringify(sockets)).toThrow(/inPage\.sockets/)
    port.close()
  })

  it('serves a program from its first instruction, bytes and files both ways', async () => {
    await openPage()
    const { server, seen } = scripted(() => undefined)
    const child = spawn('/page-sockets.wasm', [], { argv0: 'page-sockets.wasm', env: { ORIVON_MEMFD_OWN: '1' }, inPage: { sha256: sha256(program), sockets: [server.socket] } })
    let out = ''
    let errors = ''
    child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
    child.stderr?.on('data', (data: Buffer) => { errors += data.toString() })
    const code = await new Promise((resolve) => { child.once('close', resolve) })
    expect(errors).toBe('')
    expect(out).toContain('server counted: 1000')
    expect(out).toContain('poll while held: 0')
    expect(code).toBe(0)
    expect(seen).toContain('grown: size 262144, at the end, views 1')
    server.close()
  }, 60_000)
})
