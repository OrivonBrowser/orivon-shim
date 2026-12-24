// A bind made while the site is over its budget of calls, which its files share: Node knows no such refusal, so it is asked
// again, and a port that is taken is told at once.

import { afterEach, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'

type Realm = typeof globalThis & { orivon?: Orivon }

afterEach(() => { delete (globalThis as Realm).orivon })

const refused = (platformCode?: string): Error => Object.assign(new Error('refused'), { code: 'limit', ...(platformCode === undefined ? {} : { platformCode }) })

async function bound (udpBind: () => Promise<unknown>): Promise<{ readonly told: string }> {
  ;(globalThis as Realm).orivon = { net: { udpBind } } as unknown as Orivon
  const dgram = await import('../dgram.js') as unknown as typeof import('node:dgram')
  const socket = dgram.createSocket('udp4')
  const told = await new Promise<string>((resolve) => {
    socket.once('listening', () => { resolve('listening') })
    socket.once('error', (error: NodeJS.ErrnoException) => { resolve(String(error.code)) })
    socket.bind(0)
  })
  if (told === 'listening') socket.close()
  return { told }
}

it('binds once the budget has room again', async () => {
  const udpBind = vi.fn(async () => {
    if (udpBind.mock.calls.length < 4) throw refused()
    return { localPort: 40_000, localAddress: '0.0.0.0', readable: new ReadableStream(), refusals: new ReadableStream(), writable: new WritableStream(), closed: new Promise(() => {}), close: async () => {} }
  })
  expect(await bound(udpBind)).toEqual({ told: 'listening' })
  expect(udpBind).toHaveBeenCalledTimes(4)
})

it('tells a taken port at once', async () => {
  const udpBind = vi.fn(async () => { throw refused('EADDRINUSE') })
  expect(await bound(udpBind)).toEqual({ told: 'EADDRINUSE' })
  expect(udpBind).toHaveBeenCalledTimes(1)
})
