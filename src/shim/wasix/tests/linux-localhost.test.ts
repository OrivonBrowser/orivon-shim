// `localhost` in both families (fixtures/linux-localhost.c): as Linux answers, with IPv4's address first where both are
// asked, on a computer with IPv6 and on one without.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { fakeNet } from './support/browser-fake.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (socketNet: SocketNet): Promise<string> => {
  const result = await runProgram(fixture('linux-localhost'), { guestSource, socketNet, args: ['linux-localhost'] })
  expect(result.stderr).toBe('')
  return result.stdout
}

/** A computer whose kernel opens nothing of IPv6, as the browser says it. */
const withoutIPv6 = (): SocketNet => {
  const { net } = fakeNet(true)
  const listen = net.listen as unknown as (opts: { family?: string }) => Promise<unknown>
  return {
    ...net,
    listen: async (opts: { family?: string }) => {
      if (opts.family === 'ipv6') throw Object.assign(new Error('no IPv6'), { code: 'unreachable', platformCode: 'EAFNOSUPPORT' })
      return await listen(opts)
    }
  } as unknown as SocketNet
}

describe('localhost', () => {
  it('has an address in each family, and 127.0.0.1 first of the two', async () => {
    expect(await run(fakeNet(true).net)).toBe(`v4: 127.0.0.1
v6: ::1
both: 127.0.0.1 ::1
v4 configured: 127.0.0.1
v6 configured: ::1
both configured: 127.0.0.1 ::1
from, to ::1: ::1
name of ::1: ip6-localhost
card has ::1: 1
if_inet6 has ::1: 1
hosts: 127.0.0.1\tlocalhost
hosts: ::1\tip6-localhost ip6-loopback
hosts: ::1\tlocalhost
`)
  }, 60_000)

  it('is 127.0.0.1 alone on a computer without IPv6, whose cards and files have no ::1', async () => {
    expect(await run(withoutIPv6())).toBe(`v4: 127.0.0.1
v6: not found
both: 127.0.0.1
v4 configured: 127.0.0.1
v6 configured: not found
both configured: 127.0.0.1
from, to ::1: ::1
name of ::1: ip6-localhost
card has ::1: 0
if_inet6 has ::1: 0
hosts: 127.0.0.1\tlocalhost
hosts: ::1\tip6-localhost ip6-loopback
`)
  }, 60_000)
})
