// A shim channel in one realm delivers each message in a task of its own, through one platform channel the realm reuses
// for every task: a new channel per delivery cost about 150 us in Chromium (200k messages took 30 s where the platform's
// own channel took 1.1 s, measured), and the one-task-per-message rhythm over a single reused channel is as fast.

import { afterEach, describe, expect, it, vi } from 'vitest'

const RealMessageChannel = globalThis.MessageChannel

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** A fresh copy of node-port.ts (so its own reused channel is not yet made), and how many platform channels it asks for. */
async function counted (): Promise<{ port: typeof import('../node-port.js'), channels: () => number }> {
  let made = 0
  vi.stubGlobal('MessageChannel', class extends RealMessageChannel { constructor () { super(); made++ } })
  vi.resetModules()
  return { port: await import('../node-port.js'), channels: () => made }
}

async function until (done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 2000; turn++) {
    if (done()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('never happened')
}

describe('a backlog of messages', () => {
  it('is taken from the front of a queue that never moves the entries behind it: an array\'s shift would, once for every message', async () => {
    const { port } = await counted()
    const shifts: number[] = []
    const realShift = Array.prototype.shift
    Array.prototype.shift = function (this: unknown[]) { if (this.length >= 5000) shifts.push(this.length); return realShift.call(this) }
    try {
      const { port1, port2 } = port.createMessageChannel()
      let heard = 0
      for (let sent = 0; sent < 20000; sent++) port1.postMessage(sent)
      port2.on('message', () => { heard++ })
      await until(() => heard === 20000)
      port1.close()
    } finally { Array.prototype.shift = realShift }
    expect(shifts).toEqual([])
  })
})

describe('delivery on a channel that stays in one realm', () => {
  it('makes one platform channel for any number of messages, not one for each', async () => {
    const { port, channels } = await counted()
    const { port1, port2 } = port.createMessageChannel()
    let heard = 0
    port2.on('message', () => { heard++ })
    for (let sent = 0; sent < 1000; sent++) port1.postMessage(sent)
    await until(() => heard === 1000)
    expect(channels()).toBeLessThanOrEqual(1)
    port1.close()
  })

  it('shares that channel between channels, and keeps each one\'s messages in the order they were posted', async () => {
    const { port, channels } = await counted()
    const pairs = [port.createMessageChannel(), port.createMessageChannel(), port.createMessageChannel()]
    const heard: number[][] = [[], [], []]
    pairs.forEach((pair, at) => { pair.port2.on('message', (value: number) => { heard[at]?.push(value) }) })
    for (let sent = 0; sent < 100; sent++) pairs.forEach((pair) => { pair.port1.postMessage(sent) })
    await until(() => heard.every((list) => list.length === 100))
    const expected = Array.from({ length: 100 }, (_, at) => at)
    expect(heard).toEqual([expected, expected, expected])
    expect(channels()).toBeLessThanOrEqual(1)
    pairs.forEach((pair) => { pair.port1.close() })
  })

  it('still runs each message in a task of its own, so what a listener awaits has run before the next is called', async () => {
    const { port } = await counted()
    const { port1, port2 } = port.createMessageChannel()
    const order: string[] = []
    port2.on('message', async (value: unknown) => {
      order.push(`got ${String(value)}`)
      await null
      order.push(`after ${String(value)}`)
    })
    port1.postMessage(1); port1.postMessage(2); port1.postMessage(3)
    order.push('posted')
    await until(() => order.length === 7)
    expect(order).toEqual(['posted', 'got 1', 'after 1', 'got 2', 'after 2', 'got 3', 'after 3'])
    port1.close()
  })
})
