// In a file of its own: the dial queue is one per realm, and a test that leaves a dial hanging would
// hold one of its places for every test after it in the same file.
import { describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { connect } from '../net.js'
import { Socket, kDial, type NetDialFn } from '../socket.js'

describe('dials wait their turn', () => {
  it('a socket destroyed while its dial waited for room is never dialled', async () => {
    const pending: Array<() => void> = []
    let dials = 0
    const hanging: NetDialFn = async () => {
      dials += 1
      return await new Promise((resolve, reject) => { pending.push(() => { reject(new Error('gave up')) }); void resolve })
    }
    const busy = Array.from({ length: 64 }, () => {
      const socket = new Socket({ [kDial]: hanging })
      socket.on('error', () => {})
      return socket.connect({ host: 'example.com', port: 6881 })
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(dials).toBe(64)
    const queued = new Socket({ [kDial]: hanging })
    queued.on('error', () => {})
    queued.connect({ host: 'example.com', port: 6882 })
    queued.destroy()
    for (const release of pending.splice(0)) release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(dials).toBe(64)
    for (const socket of busy) socket.destroy()
  })

  const two = (_host: string, _options: unknown, done: (...answer: unknown[]) => void): void => {
    done(null, [{ address: '127.0.0.1', family: 4 }, { address: '127.0.0.2', family: 4 }])
  }

  it('times an address from when it is dialled, not from when it starts waiting for room', async () => {
    const pending: Array<() => void> = []
    const dialled: string[] = []
    const dial: NetDialFn = async ({ host, port }) => {
      if (host !== 'example.com') { dialled.push(host); return createFakeTcpSocket({ remoteAddress: host, remotePort: port }).socket }
      return await new Promise((_resolve, reject) => { pending.push(() => { reject(new Error('gave up')) }) })
    }
    const busy = Array.from({ length: 64 }, () => {
      const socket = new Socket({ [kDial]: dial })
      socket.on('error', () => {})
      return socket.connect({ host: 'example.com', port: 6881 })
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const waiting = new Socket({ [kDial]: dial })
    const timedOut: unknown[] = []
    waiting.on('connectionAttemptTimeout', (address) => { timedOut.push(address) })
    const connected = new Promise((resolve) => { waiting.once('connect', resolve) })
    waiting.connect({ host: 'two.test', port: 80, lookup: two, autoSelectFamilyAttemptTimeout: 10 } as never)
    await new Promise((resolve) => setTimeout(resolve, 50))
    for (const release of pending.splice(0)) release()
    await connected
    expect(timedOut).toEqual([])
    expect(dialled).toEqual(['127.0.0.1'])
    waiting.destroy()
    for (const socket of busy) socket.destroy()
  })

  it('does not count the pauses of a busy limiter against an address', async () => {
    let refusals = 3
    const dialled: string[] = []
    ;(globalThis as { orivon?: Orivon }).orivon = {
      net: {
        connect: async ({ host, port }: { host: string, port: number }) => {
          if (refusals-- > 0) throw Object.assign(new Error('busy'), { name: 'OrivonError', code: 'limit' })
          dialled.push(host)
          return createFakeTcpSocket({ remoteAddress: host, remotePort: port }).socket
        }
      }
    } as unknown as Orivon
    const socket = connect({ host: 'two.test', port: 80, lookup: two, autoSelectFamilyAttemptTimeout: 20 } as never)
    const timedOut: unknown[] = []
    socket.on('connectionAttemptTimeout', (address) => { timedOut.push(address) })
    await new Promise((resolve) => { socket.once('connect', resolve) })
    expect(timedOut).toEqual([])
    expect(dialled).toEqual(['127.0.0.1'])
    socket.destroy()
    delete (globalThis as { orivon?: Orivon }).orivon
  })
})
