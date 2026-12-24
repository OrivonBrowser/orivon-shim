// The computer's addresses as a program lists them (fixtures/addresses.c): loopback, and what orivon.net reports.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { createOrivonClient } from '../../worker/orivon-client.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import { E } from '../errno.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const LOOPBACK = ['v4 127.0.0.1/8', 'v6 ::1/128']

const list = async (localAddresses?: () => Promise<unknown>, room?: number): Promise<string[]> => {
  const net = (localAddresses === undefined ? {} : { localAddresses }) as unknown as SocketNet
  const result = await runProgram(fixture('addresses'), { guestSource, socketNet: net, args: ['addresses', ...(room === undefined ? [] : [String(room)])] })
  expect(result.stderr).toBe('')
  return result.stdout.trimEnd().split('\n')
}

const reports = (...addresses: string[]) => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 'IPv6' : 'IPv4' }))

describe('port_addr_list', () => {
  it('lists loopback alone where the page has no localAddresses', async () => {
    expect(await list()).toEqual(['errno 0 count 2', ...LOOPBACK])
  })

  it('lists loopback alone in a Worker whose page has no localAddresses, though its orivon.net answers any name', async () => {
    const { port1, port2 } = new MessageChannel()
    const server = serveOrivon(port1, { net: {} })
    const net = createOrivonClient(port2).net as { localAddresses: () => Promise<unknown> }
    try {
      expect(net.localAddresses).toBeTypeOf('function')
      const result = await runProgram(fixture('addresses'), { guestSource, socketNet: net as unknown as SocketNet, args: ['addresses'] })
      expect(result.stdout.trimEnd().split('\n')).toEqual(['errno 0 count 2', ...LOOPBACK])
    } finally {
      await server.dispose()
      port2.close()
    }
  })

  it('adds what the page reports, once each, without a zone', async () => {
    expect(await list(reports('192.0.2.7', '127.0.0.1', '2001:db8::5', 'fe80::1%eth0', 'not an address'))).toEqual([
      'errno 0 count 5', ...LOOPBACK, 'v4 192.0.2.7/32', 'v6 2001:db8::5/128', 'v6 fe80::1/128'
    ])
  })

  it('shows one stand-in address where the page tells none, and none when the computer is offline', async () => {
    expect(await list(reports())).toEqual(['errno 0 count 3', ...LOOPBACK, 'v4 10.213.77.2/32'])
    vi.stubGlobal('navigator', { onLine: false })
    try {
      expect(await list(reports())).toEqual(['errno 0 count 2', ...LOOPBACK])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('says how many there are when the room is too small', async () => {
    expect(await list(reports('192.0.2.7'), 2)).toEqual([`errno ${E.OVERFLOW} count 3`])
  })

  it('lists loopback alone for a site that may not ask', async () => {
    const denied = async (): Promise<never> => { throw Object.assign(new Error('denied'), { code: 'denied' }) }
    expect(await list(denied)).toEqual(['errno 0 count 2', ...LOOPBACK])
  })
})
