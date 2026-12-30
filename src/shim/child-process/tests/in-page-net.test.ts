// What a page hears of its program's network without asking: a server that listens and one that stopped, and what the
// site's permissions refused. The program is ../../wasix/tests/fixtures/sockets.c, in a Worker of its own as in a tab,
// started by `startProgram`. The first case is the first start, whose program is read.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { setProgram, startProgram } from '../../programs.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { openPage, removeSite, served, setUpSite, sha256 } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const program = fixture('sockets')

beforeAll(async () => {
  await setUpSite()
  served.set('/sockets.wasm', program)
}, 60_000)
afterAll(removeSite)
afterEach(() => { vi.unstubAllGlobals() })

/** The bytes of the last start's files that had come, each time some did. */
let loaded: number[] = []

/** What the page hears from a run of the program over `net`, and the lines it printed. */
async function heard (net: object, args: string[]): Promise<{ events: unknown[], lines: string[] }> {
  loaded = []
  const orivon = await openPage()
  vi.stubGlobal('orivon', { ...orivon, fs: orivon.fs, net } as unknown as Orivon)
  setProgram('sockets', { url: '/sockets.wasm', sha256: sha256(program) })
  const child = startProgram('sockets', args)
  const events: unknown[] = []
  child.on('loading', ({ loaded: now }: { loaded: number }) => { loaded.push(now) })
  for (const name of ['listening', 'unlistening', 'refused']) child.on(name, (what: unknown) => { events.push([name, what]) })
  let out = ''
  child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
  await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject) })
  return { events, lines: out.trimEnd().split('\n') }
}

const denied = async (): Promise<never> => { throw Object.assign(new Error('denied'), { name: 'OrivonError', code: 'denied' }) }

describe('a started program', () => {
  it('says where it listens, and that it no longer does', async () => {
    const listen = listenViaRealSocket()
    const { events, lines } = await heard({ listen, connect: denied, udpBind: denied, lookup: denied }, ['anyserver'])
    expect(lines).toEqual(['bind: 0', 'listen: 0'])
    const at = { address: expect.stringMatching(/^(0\.0\.0\.0|127\.0\.0\.1)$/) as string, port: expect.any(Number) as number, family: 'IPv4', outside: true }
    expect(events).toEqual([['listening', at], ['unlistening', at]])
    expect(loaded.at(-1)).toBe(program.length)
  }, 60_000)

  it('says what the permissions of the site refused it', async () => {
    const net = { listen: denied, connect: denied, udpBind: denied, lookup: denied }
    expect(await heard(net, ['anyserver'])).toEqual({
      events: [['refused', { syscall: 'listen', address: '0.0.0.0', port: 0, code: 'EACCES' }]], lines: ['bind: 0', 'listen: Permission denied']
    })
    expect((await heard(net, ['client', '4'])).events).toEqual([['refused', { syscall: 'connect', address: '127.0.0.1', port: 4, code: 'EACCES' }]])
  }, 60_000)

  it('is refused by a name the page has not set', () => {
    expect(() => startProgram('nobody')).toThrow(/nobody is no program of this page/)
  })
})
